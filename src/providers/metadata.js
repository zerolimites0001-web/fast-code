import { loadCache, saveCache } from '../storage/cache.js';
import { isReasoningModelId } from './thinking.js';
import { fetchWithRetry } from './retry.js';
import { normalizeModelsDevProvider } from './models-dev-providers.js';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 9000;

// Fallback specs for offline cold starts
const FALLBACK_META = {
  'claude-opus-4': { contextLength: 200000, maxOutputTokens: 32000, reasoning: true, vision: true, costIn: 15, costOut: 75 },
  'claude-sonnet-4': { contextLength: 200000, maxOutputTokens: 16384, reasoning: true, vision: true, costIn: 3, costOut: 15 },
  'claude-3-7-sonnet': { contextLength: 200000, maxOutputTokens: 16384, reasoning: true, vision: true, costIn: 3, costOut: 15 },
  'claude-3-5-sonnet': { contextLength: 200000, maxOutputTokens: 8192, vision: true, costIn: 3, costOut: 15 },
  'gpt-4.1': { contextLength: 1047576, maxOutputTokens: 32768, vision: true, costIn: 2, costOut: 8 },
  'gpt-4o': { contextLength: 128000, maxOutputTokens: 16384, vision: true, costIn: 2.5, costOut: 10 },
  'o3': { contextLength: 200000, maxOutputTokens: 100000, reasoning: true, vision: true, costIn: 2, costOut: 8 },
  'o4-mini': { contextLength: 200000, maxOutputTokens: 100000, reasoning: true, vision: true, costIn: 1.1, costOut: 4.4 },
  'gemini-2.5-pro': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true, vision: true, costIn: 1.25, costOut: 10 },
  'gemini-2.5-flash': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true, vision: true, costIn: 0.15, costOut: 0.6 },
  'gemini-3': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true, vision: true },
  'deepseek-chat': { contextLength: 128000, maxOutputTokens: 8192, costIn: 0.27, costOut: 1.1 },
  'deepseek-reasoner': { contextLength: 128000, maxOutputTokens: 65536, reasoning: true, costIn: 0.55, costOut: 2.19 },
  'deepseek-r1': { contextLength: 128000, maxOutputTokens: 32768, reasoning: true },
  'deepseek-v3': { contextLength: 128000, maxOutputTokens: 16384 },
  'llama-3.3-70b': { contextLength: 128000, maxOutputTokens: 8192 },
  'llama-4': { contextLength: 1048576, maxOutputTokens: 16384, vision: true },
  'qwen2.5-coder': { contextLength: 128000, maxOutputTokens: 8192 },
  'qwen3': { contextLength: 128000, maxOutputTokens: 16384, reasoning: true },
  'kimi-k2': { contextLength: 131072, maxOutputTokens: 16384 },
  'nemotron': { contextLength: 131072, maxOutputTokens: 16384, reasoning: true },
  'grok-3': { contextLength: 131072, maxOutputTokens: 16384, reasoning: true },
  'devstral': { contextLength: 128000, maxOutputTokens: 8192 },
};

let memoryCache = null;

async function getCache() {
  if (!memoryCache) {
    memoryCache = await loadCache();
  }
  return memoryCache;
}

async function fetchJson(url, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchWithRetry(url, { headers, signal: ctrl.signal }, { label: 'Model metadata' });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${txt.slice(0, 180)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// Primary open-source specification catalog: https://models.dev/api.json
// Provides accurate context limits, max output, $/1M costs, vision modalities, and reasoning flags per provider.
export async function ensureModelsDevCatalog(force = false) {
  const cache = await getCache();
  const age = Date.now() - (cache.modelsDev?.fetchedAt || 0);
  if (!force && cache.modelsDev?.providers && cache.modelsDev?.providerSpecs && age < CACHE_TTL_MS) {
    return cache.modelsDev;
  }
  try {
    const raw = await fetchJson('https://models.dev/api.json');
    const providers = {};
    const providerSpecs = {};
    const flatBySlug = {};

    for (const [provKey, provObj] of Object.entries(raw || {})) {
      if (!provObj?.models || typeof provObj.models !== 'object') continue;
      const pMap = {};
      for (const [mId, m] of Object.entries(provObj.models)) {
        const inputMods = m.modalities?.input || [];
        const entry = {
          id: mId,
          name: m.name || mId,
          contextLength: Number(m.limit?.context) || null,
          maxOutputTokens: Number(m.limit?.output) || null,
          pricing: m.cost
            ? {
                inputPer1M: Number(m.cost.input) || 0,
                outputPer1M: Number(m.cost.output) || 0,
                cacheReadPer1M: Number(m.cost.cache_read) || 0,
              }
            : null,
          reasoning: Boolean(m.reasoning ?? m.capabilities?.reasoning),
          vision: inputMods.includes('image'),
          tools: m.tool_call ?? m.capabilities?.tools ?? true,
        };
        pMap[mId.toLowerCase()] = entry;
        const short = mId.includes('/') ? mId.split('/').slice(1).join('/') : mId;
        if (!flatBySlug[mId.toLowerCase()]) flatBySlug[mId.toLowerCase()] = entry;
        if (!flatBySlug[short.toLowerCase()]) flatBySlug[short.toLowerCase()] = entry;
      }
      providers[provKey.toLowerCase()] = pMap;
      const spec = normalizeModelsDevProvider(provKey, provObj);
      if (spec) providerSpecs[spec.id] = spec;
    }

    cache.modelsDev = { fetchedAt: Date.now(), providers, providerSpecs, flatBySlug };
    await saveCache(cache).catch(() => {});
    return cache.modelsDev;
  } catch {
    return cache.modelsDev || { providers: {}, providerSpecs: {}, flatBySlug: {} };
  }
}

// Secondary catalog: OpenRouter public API (pricing here is per-token USD, normalized to per-1M USD).
export async function ensureOpenRouterCatalog(force = false) {
  const cache = await getCache();
  const age = Date.now() - (cache.openrouterCatalog?.fetchedAt || 0);
  if (!force && cache.openrouterCatalog?.bySlug && age < CACHE_TTL_MS) {
    return cache.openrouterCatalog.bySlug;
  }
  try {
    const json = await fetchJson('https://openrouter.ai/api/v1/models');
    const bySlug = {};
    for (const m of json?.data || []) {
      const promptPerTok = Number(m.pricing?.prompt);
      const compPerTok = Number(m.pricing?.completion);
      const hasPricing = Number.isFinite(promptPerTok) && Number.isFinite(compPerTok) && (promptPerTok > 0 || compPerTok > 0);
      const inputMods = m.architecture?.input_modalities || [];
      const entry = {
        id: m.id,
        name: m.name,
        contextLength: Number(m.context_length || m.top_provider?.context_length) || null,
        maxOutputTokens: Number(m.top_provider?.max_completion_tokens) || null,
        pricing: hasPricing
          ? {
              inputPer1M: promptPerTok * 1_000_000,
              outputPer1M: compPerTok * 1_000_000,
            }
          : null,
        vision: inputMods.includes('image') || String(m.architecture?.modality || '').includes('image'),
        reasoning: Array.isArray(m.supported_parameters) && m.supported_parameters.includes('reasoning'),
        description: m.description ? m.description.slice(0, 180) : '',
      };
      bySlug[m.id.toLowerCase()] = entry;
      const short = m.id.includes('/') ? m.id.split('/').slice(1).join('/').toLowerCase() : m.id.toLowerCase();
      if (!bySlug[short]) bySlug[short] = entry;
    }
    cache.openrouterCatalog = { fetchedAt: Date.now(), bySlug };
    await saveCache(cache).catch(() => {});
    return bySlug;
  } catch {
    return cache.openrouterCatalog?.bySlug || {};
  }
}

export function parseOpenAICompatibleModels(provider, json) {
  const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
  return rawList.map((m) => {
    const promptPerTok = Number(m.pricing?.prompt);
    const compPerTok = Number(m.pricing?.completion);
    const hasPricing =
      m.pricing?.prompt != null &&
      m.pricing?.completion != null &&
      Number.isFinite(promptPerTok) &&
      Number.isFinite(compPerTok);
    return {
      id: m.id || m.name,
      name: m.name || m.id,
      ownedBy: m.owned_by || null,
      contextLength: Number(m.context_length || m.top_provider?.context_length) || null,
      maxOutputTokens: Number(m.top_provider?.max_completion_tokens || m.max_output_tokens) || null,
      pricing: hasPricing
        ? { inputPer1M: promptPerTok * 1_000_000, outputPer1M: compPerTok * 1_000_000 }
        : null,
      vision:
        Boolean(m.architecture?.input_modalities?.includes('image')) ||
        /vision|vl|4o|4\.1|gemini|claude-3|claude-4|sonnet|opus/i.test(m.id || ''),
      reasoning:
        (Array.isArray(m.supported_parameters) && m.supported_parameters.includes('reasoning')) ||
        /r1|reasoner|thinking|o1|o3|o4|qwq/i.test(m.id || ''),
      description: m.description ? m.description.slice(0, 160) : '',
      source: provider.id,
    };
  });
}

export async function fetchProviderModels(provider, apiKey, { force = false } = {}) {
  const cache = await getCache();
  const key = `${provider.id}:${provider.baseUrl}`;
  const age = Date.now() - (cache.updatedAt?.[key] || 0);
  if (!force && cache.providers?.[key] && age < CACHE_TTL_MS) {
    return cache.providers[key];
  }

  let models = [];
  if (provider.protocol === 'google') {
    if (!apiKey) throw new Error('Missing API key for Google Gemini');
    const url = `${provider.baseUrl}/models?pageSize=100&key=${encodeURIComponent(apiKey)}`;
    const json = await fetchJson(url);
    models = (json.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => {
        const id = (m.name || '').replace(/^models\//, '');
        return {
          id,
          name: m.displayName || id,
          contextLength: Number(m.inputTokenLimit) || null,
          maxOutputTokens: Number(m.outputTokenLimit) || null,
          reasoning: Boolean(m.thinking) || /2\.5|3\.|gemini-4|thinking/.test(id),
          vision: true,
          description: m.description ? m.description.slice(0, 160) : '',
          source: 'google',
        };
      });
  } else if (provider.protocol === 'anthropic') {
    if (!apiKey) throw new Error('Missing API key for Anthropic');
    const json = await fetchJson(`${provider.baseUrl}/models?limit=100`, {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    });
    models = (json.data || []).map((m) => ({
      id: m.id,
      name: m.display_name || m.id,
      createdAt: m.created_at || null,
      vision: true,
      source: 'anthropic',
    }));
  } else {
    const headers = { ...(provider.extraHeaders || {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const endpoint = provider.modelsEndpoint || '/models';
    const json = await fetchJson(`${provider.baseUrl}${endpoint}`, headers);
    models = parseOpenAICompatibleModels(provider, json);
  }

  const [modelsDev, openRouter] = await Promise.all([
    ensureModelsDevCatalog(force),
    ensureOpenRouterCatalog(force),
  ]);

  models = models.map((m) => enrichModelMetadata(provider.id, m, modelsDev, openRouter));
  models.sort((a, b) => a.id.localeCompare(b.id));

  cache.providers[key] = models;
  cache.updatedAt[key] = Date.now();
  await saveCache(cache).catch(() => {});
  return models;
}

function normalizeModelSlug(id) {
  return String(id || '')
    .toLowerCase()
    .replace(/:free$|:exacto$|:beta$/g, '')
    .replace(/-\d{8}$|-\d{4}-\d{2}-\d{2}$/g, '');
}

function lookupInMap(map, id) {
  if (!map || !id) return null;
  const lower = id.toLowerCase();
  const norm = normalizeModelSlug(id);
  const short = lower.includes('/') ? lower.split('/').slice(1).join('/') : lower;
  const shortNorm = normalizeModelSlug(short);
  return map[lower] || map[norm] || map[short] || map[shortNorm] || null;
}

function enrichModelMetadata(providerId, model, modelsDev, openRouter) {
  const mdProvKey = providerId === 'google' ? 'google' : providerId === 'nvidia' ? 'nvidia' : providerId;
  const mdProv = modelsDev?.providers?.[mdProvKey] || {};
  const mdExact = lookupInMap(mdProv, model.id) || lookupInMap(modelsDev?.flatBySlug, model.id);
  const orExact = lookupInMap(openRouter, model.id);

  const normLower = normalizeModelSlug(model.id);
  const fbKey = Object.keys(FALLBACK_META).find((k) => normLower.includes(k));
  const fb = fbKey ? FALLBACK_META[fbKey] : null;

  const pricing =
    model.pricing ||
    mdExact?.pricing ||
    orExact?.pricing ||
    (fb?.costIn != null ? { inputPer1M: fb.costIn, outputPer1M: fb.costOut } : null);

  return {
    ...model,
    contextLength: model.contextLength || mdExact?.contextLength || orExact?.contextLength || fb?.contextLength || null,
    maxOutputTokens:
      model.maxOutputTokens || mdExact?.maxOutputTokens || orExact?.maxOutputTokens || fb?.maxOutputTokens || null,
    pricing,
    vision: model.vision ?? mdExact?.vision ?? orExact?.vision ?? fb?.vision ?? false,
    reasoning:
      Boolean(model.reasoning) ||
      Boolean(mdExact?.reasoning) ||
      Boolean(orExact?.reasoning) ||
      Boolean(fb?.reasoning) ||
      isReasoningModelId(model.id),
    description: model.description || orExact?.description || '',
  };
}

export async function getModelMetadata(provider, modelId, apiKey, config = null) {
  const cache = await getCache();
  const key = `${provider.id}:${provider.baseUrl}`;
  const cachedList = cache.providers?.[key] || [];
  const found = cachedList.find((m) => m.id === modelId);

  const modelsDev = cache.modelsDev || { providers: {}, flatBySlug: {} };
  const openRouter = cache.openrouterCatalog?.bySlug || {};

  // Warm metadata catalogs quietly in background if missing
  if (!cache.modelsDev?.fetchedAt) {
    ensureModelsDevCatalog(false).catch(() => {});
  }
  // Kilo's public model catalog works without a key, including for anonymous free models.
  if (!found && (apiKey || provider.id === 'kilo')) {
    fetchProviderModels(provider, apiKey).catch(() => {});
  }

  const enriched = enrichModelMetadata(provider.id, found || { id: modelId }, modelsDev, openRouter);

  // A custom model registration always wins over catalog metadata.
  const custom = config?.customModels?.[provider.id]?.[modelId];
  if (custom) {
    if (custom.contextLength) enriched.contextLength = Number(custom.contextLength) || enriched.contextLength;
    if (custom.maxOutputTokens) enriched.maxOutputTokens = Number(custom.maxOutputTokens) || enriched.maxOutputTokens;
    if (typeof custom.reasoning === 'boolean') enriched.reasoning = custom.reasoning;
    if (typeof custom.vision === 'boolean') enriched.vision = custom.vision;
    enriched.custom = true;
  }

  return enriched;
}

export function estimateCost(meta, usage) {
  if (!meta?.pricing || !usage) return null;
  const inPer1M = meta.pricing.inputPer1M ?? (meta.pricing.prompt ? meta.pricing.prompt * 1_000_000 : 0);
  const outPer1M = meta.pricing.outputPer1M ?? (meta.pricing.completion ? meta.pricing.completion * 1_000_000 : 0);
  return ((usage.inputTokens || 0) / 1_000_000) * inPer1M + ((usage.outputTokens || 0) / 1_000_000) * outPer1M;
}
