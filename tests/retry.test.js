import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithRetry, isRetryableProviderError, extractProviderErrorText } from '../src/providers/retry.js';
import { streamOpenAI } from '../src/providers/openai.js';
import { streamAnthropic } from '../src/providers/anthropic.js';
import { streamGoogle } from '../src/providers/google.js';

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

async function withFetch(mock, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('classifier finds retryable failures in nested gateway error formats', () => {
  const payload = {
    result: {
      error: {
        status: 'RESOURCE_EXHAUSTED',
        details: [{ code: 'RATE_LIMIT_EXCEEDED', message: 'Please try again later' }],
      },
    },
  };
  assert.match(extractProviderErrorText(payload), /RATE_LIMIT_EXCEEDED/);
  assert.equal(isRetryableProviderError(400, payload), true);
  assert.equal(isRetryableProviderError(503, { error: 'upstream temporarily unavailable' }), true);
  assert.equal(isRetryableProviderError(null, { error: { code: 501, message: 'not implemented' } }), false);
});

test('retry honors Retry-After and retries a 429 response', async () => {
  let calls = 0;
  const delays = [];
  await withFetch(async () => {
    calls++;
    return calls === 1
      ? jsonResponse({ error: { message: 'Too many requests' } }, 429, { 'Retry-After': '2' })
      : jsonResponse({ ok: true });
  }, async () => {
    const response = await fetchWithRetry('https://provider.invalid/test', {}, {
      maxAttempts: 3,
      random: () => 0,
      sleep: async (delay) => delays.push(delay),
    });
    assert.equal(response.status, 200);
  });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2000]);
});

test('mislabelled transient 4xx and temporary network failures retry', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    if (calls === 1) return jsonResponse({ result: { error: { code: 'RATE_LIMIT_EXCEEDED' } } }, 400);
    if (calls === 2) throw new TypeError('fetch failed');
    return jsonResponse({ ok: true });
  }, async () => {
    const response = await fetchWithRetry('https://provider.invalid/test', {}, {
      maxAttempts: 3,
      random: () => 0,
      sleep: async () => {},
    });
    assert.equal(response.status, 200);
  });
  assert.equal(calls, 3);
});

test('authentication and malformed-request failures are not retried', async () => {
  assert.equal(isRetryableProviderError(401, { error: { message: 'Invalid API key' } }), false);
  assert.equal(isRetryableProviderError(400, { error: { message: 'Invalid request: unsupported model' } }), false);
  let calls = 0;
  await withFetch(async () => {
    calls++;
    return jsonResponse({ error: { message: 'Invalid API key' } }, 401);
  }, async () => {
    const response = await fetchWithRetry('https://provider.invalid/test', {}, { sleep: async () => {} });
    assert.equal(response.status, 401);
  });
  assert.equal(calls, 1);
});

test('OpenAI-compatible streams retry nested transient SSE errors before emitting content', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    const body = calls === 1
      ? 'data: {"error":{"code":429,"message":"Rate limit exceeded"}}\n\n'
      : 'data: {"choices":[{"delta":{"content":"Recovered"}}]}\n\ndata: [DONE]\n\n';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }, async () => {
    const result = await streamOpenAI({
      provider: { id: 'test', label: 'Test', protocol: 'openai', baseUrl: 'https://provider.invalid/v1', requiresKey: false },
      apiKey: '',
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
    });
    assert.equal(result.content, 'Recovered');
  });
  assert.equal(calls, 2);
});

test('Anthropic stream retries an overloaded SSE error before any content', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    const body = calls === 1
      ? 'data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded, try again later"}}\n\n'
      : 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Anthropic recovered"}}\n\n' +
        'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }, async () => {
    const result = await streamAnthropic({
      provider: { id: 'anthropic', label: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://anthropic.invalid/v1', requiresKey: true },
      apiKey: 'test-key',
      model: 'claude-sonnet-4',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
    });
    assert.equal(result.content, 'Anthropic recovered');
  });
  assert.equal(calls, 2);
});

test('Gemini stream retries nested transient SSE errors before any content', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    const body = calls === 1
      ? 'data: {"error":{"status":"UNAVAILABLE","details":[{"message":"Temporarily unavailable"}]}}\n\n'
      : 'data: {"candidates":[{"content":{"parts":[{"text":"Gemini recovered"}]}}]}\n\n';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }, async () => {
    const result = await streamGoogle({
      provider: { id: 'google', label: 'Google Gemini', protocol: 'google', baseUrl: 'https://google.invalid/v1beta', requiresKey: true },
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
    });
    assert.equal(result.content, 'Gemini recovered');
  });
  assert.equal(calls, 2);
});

test('streams do not retry after partial text has already been emitted', async () => {
  let calls = 0;
  const chunks = [];
  await withFetch(async () => {
    calls++;
    return new Response(
      'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n' +
      'data: {"error":{"code":429,"message":"Rate limit exceeded"}}\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }
    );
  }, async () => {
    await assert.rejects(
      streamOpenAI({
        provider: { id: 'test', label: 'Test', protocol: 'openai', baseUrl: 'https://provider.invalid/v1', requiresKey: false },
        apiKey: '',
        model: 'test-model',
        messages: [{ role: 'user', content: 'hello' }],
        tools: [],
        onText: (chunk) => chunks.push(chunk),
      }),
      /Rate limit exceeded/
    );
  });
  assert.equal(calls, 1);
  assert.deepEqual(chunks, ['Partial']);
});
