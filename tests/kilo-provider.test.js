import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveProvider, detectInitialProvider, resolveApiKey } from '../src/providers/registry.js';
import { resolveProvider as resolveConfigProvider } from '../src/config/providers.js';
import { parseOpenAICompatibleModels } from '../src/providers/metadata.js';
import { streamOpenAI } from '../src/providers/openai.js';

test('Kilo uses the documented API root and /models catalog endpoint', () => {
  const provider = resolveProvider('kilo', {});
  const legacyProvider = resolveConfigProvider('kilo', {});
  assert.equal(legacyProvider.baseUrl, provider.baseUrl);
  assert.equal(legacyProvider.modelsEndpoint, provider.modelsEndpoint);
  assert.equal(provider.baseUrl, 'https://ai-gateway.kilo.ai/api/v1');
  assert.equal(provider.modelsEndpoint, '/models');
  assert.equal(`${provider.baseUrl}${provider.modelsEndpoint}`, 'https://ai-gateway.kilo.ai/api/v1/models');
  assert.equal(`${provider.baseUrl}/chat/completions`, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
  assert.equal(provider.defaultModel, 'kilo-auto/free');
  assert.equal(provider.requiresKey, false);
  assert.deepEqual(provider.envKeys, ['KILO_API_KEY']);
});

test('Kilo is selectable with either a saved key or public free access', () => {
  const savedConfig = { apiKeys: { kilo: 'saved-kilo-key' } };
  const provider = resolveProvider('kilo', savedConfig);
  assert.equal(resolveApiKey(provider, savedConfig), 'saved-kilo-key');
  assert.equal(detectInitialProvider(savedConfig), 'kilo');
  assert.equal(resolveProvider('kilo', {}).requiresKey, false);
});

test('Kilo OpenAI-compatible catalog metadata parses context and per-token prices', () => {
  const provider = resolveProvider('kilo', {});
  const [model] = parseOpenAICompatibleModels(provider, {
    data: [{
      id: 'anthropic/claude-sonnet-4.5',
      object: 'model',
      owned_by: 'anthropic',
      name: 'Claude Sonnet 4.5',
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015' },
    }],
  });
  assert.equal(model.id, 'anthropic/claude-sonnet-4.5');
  assert.equal(model.name, 'Claude Sonnet 4.5');
  assert.equal(model.contextLength, 200000);
  assert.deepEqual(model.pricing, { inputPer1M: 3, outputPer1M: 15 });
  assert.equal(model.vision, true);
  assert.equal(model.source, 'kilo');
});

test('Kilo free models retain zero-cost pricing metadata', () => {
  const provider = resolveProvider('kilo', {});
  const [model] = parseOpenAICompatibleModels(provider, {
    data: [{ id: 'kilo-auto/free', pricing: { prompt: '0', completion: '0' } }],
  });
  assert.deepEqual(model.pricing, { inputPer1M: 0, outputPer1M: 0 });
});

test('Kilo chat requests use the documented OpenAI-compatible route and Bearer auth', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url: String(url), options };
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"Kilo works"},"finish_reason":null}]}\n\n' +
      'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } }
    );
  };

  try {
    const provider = resolveProvider('kilo', {});
    const result = await streamOpenAI({
      provider,
      apiKey: 'test-kilo-key',
      model: 'anthropic/claude-sonnet-4.5',
      systemPrompt: 'test prompt',
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
    });
    assert.equal(request.url, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers.Authorization, 'Bearer test-kilo-key');
    assert.equal(JSON.parse(request.options.body).model, 'anthropic/claude-sonnet-4.5');
    assert.equal(result.content, 'Kilo works');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
