import { loadCache, saveCache } from './store.js';
import { fetchWithRetry } from '../providers/retry.js';

const CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const FETCH_TIMEOUT_MS = 8000;

// Minimal fallback metadata so cold offline boots still know context limits for flagship models.
const FALLBACK_META = {
  'claude-sonnet-4': { contextLength: 200000, maxOutputTokens: 16384, reasoning: true },
  'claude-opus-4': { contextLength: 200000, maxOutputTokens: 16384, reasoning: true },
  'claude-3-7-sonnet': { contextLength: 200000, maxOutputTokens: 16384, reasoning: true },
  'claude-3-5-sonnet': { contextLength: 200000, maxOutputTokens: 8192 },
  'gpt-4.1': { contextLength: 1047576, maxOutputTokens: 32768 },
  'gpt-4o': { contextLength: 128000, maxOutputTokens: 16384 },
  'o3': { contextLength: 200000, maxOutputTokens: 100000, reasoning: true },
  'o4-mini': { contextLength: 200000, maxOutputTokens: 100000, reasoning: true },
  'gemini-2.5-pro': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true },
  'gemini-2.5-flash': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true },
  'gemini-3': { contextLength: 1048576, maxOutputTokens: 65536, reasoning: true },
  'deepseek-chat': { contextLength: 128000, maxOutputTokens: 8192 },
  'deepseek-reasoner': { contextLength: 128000, maxOutputTokens: 65536, reasoning: true },
  'deepseek-r1': { contextLength: 128000, maxOutputTokens: 32768, reasoning: true },
  'deepseek-v3': { contextLength: 128000, maxOutputTokens: 16384 },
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

// Public OpenRouter catalog has context_length, pricing, max_completion_tokens without needing any API key.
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
      const entry = {
        id: m.id,
        name: m.name,
        contextLength: m.context_length || m.top_provider?.context_length || null,
        maxOutputTokens: m.top_provider?.max_completion_tokens || null,
        pricing: m.pricing
          ? {
              prompt: Number(m.pricing.prompt) || 0,
              completion: Number(m.pricing.completion) || 0,
            }
          : null,
        architecture: m.architecture?.modality || null,
        reasoning: Array.isArray(m.supported_parameters) && m.supported_parameters.includes('reasoning'),
        description: m.description ? m.description.slice(0, 180) : '',
      };
      bySlug[m.id] = entry;
      const short = m.id.includes('/') ? m.id.split('/').slice(1).join('/') : m.id;
      if (!bySlug[short]) bySlug[short] = entry;
    }
    cache.openrouterCatalog = { fetchedAt: Date.now(), bySlug };
    await saveCache(cache).catch(() => {});
    return bySlug;
  } catch {
    return cache.openrouterCatalog?.bySlug || {};
  }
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
          contextLength: m.inputTokenLimit || null,
          maxOutputTokens: m.outputTokenLimit || null,
          reasoning: Boolean(m.thinking) || /2\.5|3\.|gemini-4|thinking/.test(id),
          description: m.description ? m.description.slice(0, 160) : '',
          supportedMethods: m.supportedGenerationMethods || [],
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
      source: 'anthropic',
    }));
  } else {
    // OpenAI-compatible (OpenAI, NVIDIA NIM, DeepSeek, OpenRouter, Groq, Ollama, Custom)
    const headers = { ...(provider.extraHeaders || {}) };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const endpoint = provider.modelsEndpoint || '/models';
    const json = await fetchJson(`${provider.baseUrl}${endpoint}`, headers);
    const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
    models = rawList.map((m) => ({
      id: m.id || m.name,
      name: m.name || m.id,
      ownedBy: m.owned_by || null,
      contextLength: m.context_length || m.top_provider?.context_length || null,
      maxOutputTokens: m.top_provider?.max_completion_tokens || m.max_output_tokens || null,
      pricing: m.pricing
        ? {
            prompt: Number(m.pricing.prompt) || 0,
            completion: Number(m.pricing.completion) || 0,
          }
        : null,
      architecture: m.architecture?.modality || null,
      reasoning:
        (Array.isArray(m.supported_parameters) && m.supported_parameters.includes('reasoning')) ||
        /r1|reasoner|thinking|o1|o3|o4|qwq/i.test(m.id || ''),
      description: m.description ? m.description.slice(0, 160) : '',
      source: provider.id,
    }));
  }

  // Enrich sparse metadata (like NVIDIA NIM / OpenAI / Anthropic) with OpenRouter catalog if available.
  const catalog = await ensureOpenRouterCatalog(false);
  models = models.map((m) => enrichWithCatalog(m, catalog));
  models.sort((a, b) => a.id.localeCompare(b.id));

  cache.providers[key] = models;
  cache.updatedAt[key] = Date.now();
  await saveCache(cache).catch(() => {});
  return models;
}

function enrichWithCatalog(model, catalog) {
  const idLower = (model.id || '').toLowerCase();
  const stripped = idLower.includes('/') ? idLower.split('/').slice(1).join('/') : idLower;
  const cat =
    catalog[model.id] ||
    catalog[idLower] ||
    catalog[stripped] ||
    Object.values(catalog).find((c) => idLower.endsWith('/' + (c.id || '').split('/').pop()));

  const fbKey = Object.keys(FALLBACK_META).find((k) => idLower.includes(k));
  const fb = fbKey ? FALLBACK_META[fbKey] : null;

  return {
    ...model,
    contextLength: model.contextLength || cat?.contextLength || fb?.contextLength || null,
    maxOutputTokens: model.maxOutputTokens || cat?.maxOutputTokens || fb?.maxOutputTokens || null,
    pricing: model.pricing || cat?.pricing || null,
    architecture: model.architecture || cat?.architecture || null,
    reasoning: model.reasoning ?? cat?.reasoning ?? fb?.reasoning ?? false,
    description: model.description || cat?.description || '',
  };
}

// Fast non-blocking metadata lookup for startup banner (reads disk cache synchronously or fallback, refreshes in bg).
export async function getModelMetadata(provider, modelId, apiKey) {
  const cache = await getCache();
  const key = `${provider.id}:${provider.baseUrl}`;
  const cachedList = cache.providers?.[key] || [];
  let found = cachedList.find((m) => m.id === modelId);
  if (!found && (apiKey || provider.id === 'kilo')) {
    // Try quick cached OpenRouter enrichment without waiting on network if cold
    const cat = cache.openrouterCatalog?.bySlug || {};
    found = enrichWithCatalog({ id: modelId }, cat);
    // Kick off background refresh silently so next turn / /meta has full live data
    fetchProviderModels(provider, apiKey).catch(() => {});
    return found;
  }
  const cat = cache.openrouterCatalog?.bySlug || {};
  return enrichWithCatalog(found || { id: modelId }, cat);
}

export function estimateCost(meta, usage) {
  if (!meta?.pricing || !usage) return null;
  const inCost = (usage.inputTokens || 0) * (meta.pricing.prompt || 0);
  const outCost = (usage.outputTokens || 0) * (meta.pricing.completion || 0);
  return inCost + outCost;
}
