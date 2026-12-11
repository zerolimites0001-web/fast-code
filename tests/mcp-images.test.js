import test from 'node:test';
import assert from 'node:assert/strict';
import { McpManager, normalizeMcpToolResult } from '../src/mcp/manager.js';
import { streamOpenAI } from '../src/providers/openai.js';
import { streamAnthropic } from '../src/providers/anthropic.js';
import { streamGoogle } from '../src/providers/google.js';
import { formatAttachedImageContext } from '../src/core/agent.js';

const png = Buffer.from('tiny screenshot').toString('base64');

test('image attachment prompts identify already-supplied images and discourage rereading them', () => {
  const text = formatAttachedImageContext('What is in this picture?', [{ name: 'photo.png' }, {}]);
  assert.match(text, /^What is in this picture\?/);
  assert.match(text, /photo\.png, image 2/);
  assert.match(text, /already included visually/);
  assert.match(text, /do not reread the same files/);
  assert.equal(formatAttachedImageContext('No image', []), 'No image');
});

async function captureRequest(run, responseBody) {
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (_url, options) => {
    requestBody = JSON.parse(options.body);
    return new Response(responseBody, { headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    await run();
    return requestBody;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('MCP image content blocks become vision attachments while text remains readable', () => {
  const normalized = normalizeMcpToolResult({
    content: [
      { type: 'text', text: 'Screenshot captured from the game.' },
      { type: 'image', mimeType: 'image/png', data: png },
    ],
  });
  assert.match(normalized.output, /Screenshot captured/);
  assert.equal(normalized.attachments.length, 1);
  assert.equal(normalized.attachments[0].mimeType, 'image/png');
  assert.equal(normalized.attachments[0].data, png);
});

test('MCP embedded image resources are forwarded and non-image blobs are not', () => {
  const normalized = normalizeMcpToolResult({
    content: [
      { type: 'resource', resource: { uri: 'file:///screenshot.png', mimeType: 'image/png', blob: png } },
      { type: 'resource', resource: { uri: 'file:///notes.txt', mimeType: 'text/plain', text: 'Text resource' } },
    ],
  });
  assert.equal(normalized.attachments.length, 1);
  assert.match(normalized.output, /Text resource/);
  assert.equal(normalized.isError, false);
});

test('MCP manager returns screenshot attachments from tool calls for the agent vision adapters', async () => {
  const manager = new McpManager();
  manager.tools = [{ exposedName: 'mcp__game__print_screenshot', serverId: 'game', remoteName: 'print_screenshot' }];
  manager.clients.set('game', { callTool: async () => ({ content: [{ type: 'image', mimeType: 'image/png', data: png }] }) });
  const result = await manager.executeMcpTool('mcp__game__print_screenshot', {});
  assert.equal(result.attachments[0].data, png);
  assert.match(result.output, /Image attachment/);
});

test('OpenAI-compatible models receive MCP screenshots as image_url message parts', async () => {
  const body = await captureRequest(() => streamOpenAI({
    provider: { id: 'test', label: 'Test', protocol: 'openai', baseUrl: 'https://provider.invalid/v1', requiresKey: false },
    apiKey: '', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'mcp__game__print_screenshot', args: {} }] },
      { role: 'tool', toolCallId: 'call-1', toolName: 'mcp__game__print_screenshot', content: 'Screenshot', attachments: [{ name: 'screen.png', mimeType: 'image/png', data: png }] },
    ],
  }), 'data: [DONE]\n\n');
  const imageMessage = body.messages.find((message) => message.role === 'user' && Array.isArray(message.content));
  assert.equal(imageMessage.content[1].image_url.url, `data:image/png;base64,${png}`);
});

test('OpenAI-compatible models receive user-attached images as image_url parts', async () => {
  const body = await captureRequest(() => streamOpenAI({
    provider: { id: 'test', label: 'Test', protocol: 'openai', baseUrl: 'https://provider.invalid/v1', requiresKey: false },
    apiKey: '', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [{ role: 'user', content: 'Describe this image.', attachments: [{ name: 'photo.png', mimeType: 'image/png', data: png }] }],
  }), 'data: [DONE]\n\n');
  assert.equal(body.messages[0].content[0].text, 'Describe this image.');
  assert.equal(body.messages[0].content[1].image_url.url, `data:image/png;base64,${png}`);
});

test('Anthropic models receive user-attached images as base64 image blocks', async () => {
  const body = await captureRequest(() => streamAnthropic({
    provider: { id: 'anthropic', label: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://provider.invalid/v1', requiresKey: true },
    apiKey: 'key', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [{ role: 'user', content: 'Describe this image.', attachments: [{ name: 'photo.png', mimeType: 'image/png', data: png }] }],
  }), 'event: message_stop\ndata: {"type":"message_stop"}\n\n');
  assert.equal(body.messages[0].content[0].text, 'Describe this image.');
  assert.equal(body.messages[0].content[1].source.data, png);
});

test('Gemini models receive user-attached images as inlineData parts', async () => {
  const body = await captureRequest(() => streamGoogle({
    provider: { id: 'google', label: 'Google Gemini', protocol: 'google', baseUrl: 'https://provider.invalid/v1beta', requiresKey: true },
    apiKey: 'key', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [{ role: 'user', content: 'Describe this image.', attachments: [{ name: 'photo.png', mimeType: 'image/png', data: png }] }],
  }), 'data: {}\n\n');
  assert.equal(body.contents[0].parts[0].text, 'Describe this image.');
  assert.equal(body.contents[0].parts[1].inlineData.data, png);
});

test('Anthropic models receive MCP screenshots as base64 image blocks', async () => {
  const body = await captureRequest(() => streamAnthropic({
    provider: { id: 'anthropic', label: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://provider.invalid/v1', requiresKey: true },
    apiKey: 'key', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'mcp__game__print_screenshot', args: {} }] },
      { role: 'tool', toolCallId: 'call-1', toolName: 'mcp__game__print_screenshot', content: 'Screenshot', attachments: [{ name: 'screen.png', mimeType: 'image/png', data: png }] },
    ],
  }), 'event: message_stop\ndata: {"type":"message_stop"}\n\n');
  const toolResult = body.messages[1].content.find((block) => block.type === 'tool_result');
  assert.equal(toolResult.content[1].source.data, png);
  assert.equal(toolResult.content[1].source.media_type, 'image/png');
});

test('Gemini models receive MCP screenshots as inlineData parts', async () => {
  const body = await captureRequest(() => streamGoogle({
    provider: { id: 'google', label: 'Google Gemini', protocol: 'google', baseUrl: 'https://provider.invalid/v1beta', requiresKey: true },
    apiKey: 'key', model: 'vision-model', systemPrompt: '', tools: [],
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'mcp__game__print_screenshot', args: {} }] },
      { role: 'tool', toolCallId: 'call-1', toolName: 'mcp__game__print_screenshot', content: 'Screenshot', attachments: [{ name: 'screen.png', mimeType: 'image/png', data: png }] },
    ],
  }), 'data: {}\n\n');
  const userContent = body.contents.find((content) => content.role === 'user');
  assert.ok(userContent.parts.some((part) => part.inlineData?.data === png));
  assert.equal(userContent.parts.find((part) => part.inlineData).inlineData.mimeType, 'image/png');
});
