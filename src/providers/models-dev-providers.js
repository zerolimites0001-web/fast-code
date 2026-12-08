const BUILTIN_IDS = new Set(['anthropic', 'openai', 'google', 'nvidia', 'deepseek', 'kilo', 'openrouter', 'groq', 'xai', 'mistral', 'ollama']);

function normalizeBaseUrl(value) {
  if (typeof value === 'string') return value.trim().replace(/\/+$/, '');
  if (value && typeof value === 'object') return normalizeBaseUrl(value.url || value.baseURL || value.baseUrl);
  return '';
}

function getProtocol(id, provider) {
  const identity = `${id} ${provider.npm || ''}`.toLowerCase();
  if (/anthropic/.test(identity)) return 'anthropic';
  if (/google|gemini/.test(identity)) return 'google';
  if (/openai|openai-compatible|openai_compatible|azure|deepseek|groq|xai|fireworks|together|cerebras|deepinfra|perplexity|sambanova|novita|hyperbolic|friendli|nebius|cloudflare/.test(identity)) return 'openai';
  return null;
}

export function normalizeModelsDevProvider(id, provider) {
  const providerId = String(id || '').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  if (!providerId || BUILTIN_IDS.has(providerId) || !provider?.models) return null;
  const protocol = getProtocol(providerId, provider);
  const baseUrl = normalizeBaseUrl(provider.api || provider.baseUrl || provider.baseURL || provider.endpoint);
  // Expose providers only when an existing adapter can speak their protocol.
  // Some models.dev records describe models but omit the endpoint URL; those are
  // still selectable, and the wizard asks the user for that URL instead of guessing.
  if (!protocol) return null;
  const envKeys = Array.isArray(provider.env) ? provider.env.filter((key) => typeof key === 'string')
    : typeof provider.env === 'string' ? [provider.env] : [];
  const models = Object.entries(provider.models);
  const model = models.find(([, spec]) => spec?.tool_call !== false && !/embed|embedding|image|audio|transcri/i.test(spec?.name || '')) || models[0];
  return {
    id: providerId,
    label: provider.name || providerId,
    badge: 'models.dev',
    protocol,
    baseUrl,
    needsEndpoint: !baseUrl,
    envKeys,
    defaultModel: model?.[0] || '',
    modelsEndpoint: provider.modelsEndpoint || '/models',
    requiresKey: envKeys.length > 0 || provider.requiresKey !== false,
    notes: `Discovered from models.dev${provider.npm ? ` · ${provider.npm}` : ''}`,
    isModelsDev: true,
    doc: provider.doc || '',
  };
}

export function listModelsDevProviders(catalog) {
  const specs = catalog?.providerSpecs || {};
  return Object.values(specs).sort((a, b) => a.label.localeCompare(b.label));
}
