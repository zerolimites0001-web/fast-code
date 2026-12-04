// Per-provider custom model IDs.
//
// Users can register a model ID that a provider's /models endpoint does not
// advertise, optionally overriding the context window, max output, reasoning
// flag, and vision support. Overrides are stored in config.customModels:
//
//   customModels: {
//     openrouter: {
//       'vendor/model:exacto': { contextLength: 128000, maxOutputTokens: 16384, reasoning: true }
//     }
//   }

function normalizeSpec(spec) {
  const out = {
    name: spec?.name || '',
    contextLength: Number(spec?.contextLength) || null,
    maxOutputTokens: Number(spec?.maxOutputTokens) || null,
    reasoning: typeof spec?.reasoning === 'boolean' ? spec.reasoning : null,
    vision: typeof spec?.vision === 'boolean' ? spec.vision : null,
    pricing: spec?.pricing || null,
    notes: spec?.notes || '',
  };
  return out;
}

export function listCustomModels(config, providerId) {
  const bucket = config?.customModels?.[providerId] || {};
  return Object.entries(bucket).map(([id, raw]) => {
    const spec = normalizeSpec(raw);
    return {
      id,
      name: spec.name || id,
      contextLength: spec.contextLength,
      maxOutputTokens: spec.maxOutputTokens,
      reasoning: spec.reasoning,
      vision: spec.vision,
      pricing: spec.pricing,
      notes: spec.notes,
      custom: true,
    };
  });
}

export function getCustomModelSpec(config, providerId, modelId) {
  const bucket = config?.customModels?.[providerId];
  if (!bucket || !modelId) return null;
  const key = Object.keys(bucket).find((k) => k.toLowerCase() === String(modelId).toLowerCase());
  if (!key) return null;
  return { id: key, ...normalizeSpec(bucket[key]) };
}

export function saveCustomModel(config, providerId, modelId, spec) {
  const id = String(modelId || '').trim();
  if (!id) throw new Error('model id is required');
  config.customModels = config.customModels || {};
  config.customModels[providerId] = config.customModels[providerId] || {};
  const next = normalizeSpec(spec);
  // Keep an existing entry's fields when the new form left them blank.
  const prev = config.customModels[providerId][id] || {};
  config.customModels[providerId][id] = {
    ...prev,
    ...next,
    ...(next.contextLength == null && prev.contextLength != null ? { contextLength: prev.contextLength } : {}),
    ...(next.maxOutputTokens == null && prev.maxOutputTokens != null ? { maxOutputTokens: prev.maxOutputTokens } : {}),
  };
  return config.customModels[providerId][id];
}

export function removeCustomModel(config, providerId, modelId) {
  const bucket = config?.customModels?.[providerId];
  if (!bucket) return false;
  const key = Object.keys(bucket).find((k) => k.toLowerCase() === String(modelId).toLowerCase());
  if (!key) return false;
  delete bucket[key];
  if (!Object.keys(bucket).length) delete config.customModels[providerId];
  return true;
}

// Merge saved custom models into a fetched model list, overriding metadata for
// IDs that the provider already advertises.
export function mergeCustomModels(models, config, providerId) {
  const custom = listCustomModels(config, providerId);
  if (!custom.length) return models;
  const list = (models || []).map((m) => ({ ...m }));
  const byId = new Map(list.map((m) => [String(m.id).toLowerCase(), m]));
  for (const cm of custom) {
    const existing = byId.get(cm.id.toLowerCase());
    if (existing) {
      existing.name = cm.name || existing.name;
      existing.contextLength = cm.contextLength ?? existing.contextLength;
      existing.maxOutputTokens = cm.maxOutputTokens ?? existing.maxOutputTokens;
      existing.reasoning = cm.reasoning ?? existing.reasoning;
      existing.vision = cm.vision ?? existing.vision;
      existing.custom = true;
      existing.notes = cm.notes || existing.notes;
    } else {
      list.push(cm);
    }
  }
  return list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
}
