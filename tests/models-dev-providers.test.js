import test from 'node:test';
import assert from 'node:assert/strict';
import { listModelsDevProviders, normalizeModelsDevProvider } from '../src/providers/models-dev-providers.js';
import { resolveProvider } from '../src/providers/registry.js';

test('models.dev provider specs expose supported OpenAI-compatible endpoints and model defaults', () => {
  const spec = normalizeModelsDevProvider('together', {
    name: 'Together AI',
    api: 'https://api.together.xyz/v1/',
    npm: '@ai-sdk/openai-compatible',
    env: ['TOGETHER_API_KEY'],
    models: {
      'meta-llama/llama-3.3-70b': { name: 'Llama 3.3', tool_call: true },
    },
  });
  assert.equal(spec.baseUrl, 'https://api.together.xyz/v1');
  assert.equal(spec.protocol, 'openai');
  assert.equal(spec.defaultModel, 'meta-llama/llama-3.3-70b');
  assert.deepEqual(spec.envKeys, ['TOGETHER_API_KEY']);
  assert.equal(spec.requiresKey, true);
});

test('models.dev discovery excludes unsupported protocols and never guesses missing endpoints', () => {
  assert.equal(normalizeModelsDevProvider('new-provider', { name: 'Unknown', models: { a: {} } }), null);
  assert.equal(normalizeModelsDevProvider('bedrock', { name: 'Bedrock', api: 'https://example.com', npm: '@ai-sdk/amazon-bedrock', models: { a: {} } }), null);
  const missingUrl = normalizeModelsDevProvider('together', {
    name: 'Together AI', npm: '@ai-sdk/openai-compatible', models: { 'llama-3': {} },
  });
  assert.equal(missingUrl.needsEndpoint, true);
  assert.equal(missingUrl.baseUrl, '');
  const list = listModelsDevProviders({ providerSpecs: { together: { id: 'together', label: 'Together' } } });
  assert.deepEqual(list.map((provider) => provider.id), ['together']);
});

test('models.dev providers can be saved as normal selectable custom providers', () => {
  const config = {
    customProviders: {
      together: {
        label: 'Together AI', protocol: 'openai', baseUrl: 'https://api.together.xyz/v1',
        defaultModel: 'meta-llama/llama-3.3-70b', envKeys: ['TOGETHER_API_KEY'], requiresKey: true,
      },
    },
  };
  const provider = resolveProvider('together', config);
  assert.equal(provider.baseUrl, 'https://api.together.xyz/v1');
  assert.deepEqual(provider.envKeys, ['TOGETHER_API_KEY']);
});
