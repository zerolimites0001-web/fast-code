// Real reasoning/thinking levels per provider + model.
//
// Levels are derived from provider APIs and model families:
// - Anthropic: extended thinking `budget_tokens`
// - Gemini: `thinkingConfig.thinkingBudget`
// - OpenAI / OpenRouter: `reasoning_effort` / `reasoning.effort`
// - NVIDIA NIM / vLLM: `chat_template_kwargs` (enable_thinking / thinking /
//   thinking_mode / reasoning_effort), which is how Nemotron, Qwen3, GLM,
//   Kimi, MiniMax and DeepSeek models actually enable reasoning.
//
// The selected level is persisted in config.thinkingLevels as
// `${providerId}:${modelId}` -> level id.

const CLAUDE_RE = /claude|sonnet|opus|haiku/i;
const GEMINI_RE = /gemini/i;
const EFFORT_RE = /(^|[/-])(o1|o3|o4|o5|gpt-5|gpt5|grok-4|grok4)([/-]|$)/i;
const REASONING_FAMILY_RE =
  /nemotron|qwen3|qwq|deepseek-(v3|v4|r1)|deepseek.*(reasoner|thinking)|glm-(4|5)|kimi-k2|minimax-m|magistral|phi-4-reasoning|granite.*thinking|seed-oss|gpt-oss|inkling|reasoner|thinking/i;

export function isReasoningModelId(model) {
  return REASONING_FAMILY_RE.test(String(model || ''));
}

function tokenLabel(n) {
  if (n == null) return 'default';
  if (n >= 1024) return `${Math.round(n / 1024)}k`;
  return String(n);
}

function anthropicLevels(meta) {
  const maxOut = Number(meta?.maxOutputTokens) || 32000;
  const maxBudget = Math.max(1024, Math.min(31999, maxOut - 1024));
  const budget = (n) => Math.min(n, maxBudget);
  const levels = [
    { id: 'off', label: 'Off', description: 'No extended thinking' },
    { id: 'low', label: 'Light', budgetTokens: budget(2048), description: `~${tokenLabel(budget(2048))} thinking tokens` },
    { id: 'medium', label: 'Medium', budgetTokens: budget(8192), description: `~${tokenLabel(budget(8192))} thinking tokens` },
    { id: 'high', label: 'Deep', budgetTokens: budget(16384), description: `~${tokenLabel(budget(16384))} thinking tokens` },
    { id: 'max', label: 'Max', budgetTokens: maxBudget, description: `~${tokenLabel(maxBudget)} thinking tokens (model ceiling)` },
  ];
  const seen = new Set();
  return levels.filter((l) => {
    if (l.budgetTokens == null) return true;
    if (seen.has(l.budgetTokens)) return false;
    seen.add(l.budgetTokens);
    return true;
  });
}

function googleLevels(model) {
  const isPro = /pro/i.test(model);
  const maxBudget = isPro ? 32768 : 24576;
  return [
    { id: 'auto', label: 'Auto', description: 'Provider default (dynamic thinking)' },
    { id: 'off', label: 'Off', thinkingBudget: 0, description: 'Disable thinking (0 budget)' },
    { id: 'low', label: 'Light', thinkingBudget: 1024, description: '~1k thinking tokens' },
    { id: 'medium', label: 'Medium', thinkingBudget: 8192, description: '~8k thinking tokens' },
    { id: 'high', label: 'Deep', thinkingBudget: maxBudget, description: `~${tokenLabel(maxBudget)} thinking tokens` },
  ];
}

function effortLevels({ includeMinimal = false } = {}) {
  return [
    { id: 'auto', label: 'Auto', description: 'Provider default effort' },
    ...(includeMinimal ? [{ id: 'minimal', label: 'Minimal', effort: 'minimal', description: 'Fastest, least reasoning' }] : []),
    { id: 'low', label: 'Low', effort: 'low', description: 'Cheap reasoning' },
    { id: 'medium', label: 'Medium', effort: 'medium', description: 'Balanced reasoning' },
    { id: 'high', label: 'High', effort: 'high', description: 'Deepest reasoning' },
  ];
}

// NVIDIA NIM / vLLM expose reasoning through chat-template kwargs rather than
// the standard reasoning_effort. Each family uses a different flag.
function nimLevels(model) {
  const id = String(model || '').toLowerCase();

  if (/nemotron/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default (thinking on)' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { enable_thinking: false }, description: 'Disable thinking' },
      { id: 'low', label: 'Low', chatTemplateKwargs: { enable_thinking: true, low_effort: true }, description: 'Thinking on, lower effort' },
      { id: 'medium', label: 'Medium', chatTemplateKwargs: { enable_thinking: true }, description: 'Thinking on (default budget)' },
      { id: 'high', label: 'High', chatTemplateKwargs: { enable_thinking: true }, reasoningEffort: 'high', description: 'Thinking on + high effort' },
    ];
  }

  if (/deepseek.*v4|deepseek-v4/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { thinking: false }, description: 'Disable thinking' },
      { id: 'high', label: 'High', chatTemplateKwargs: { thinking: true, reasoning_effort: 'high' }, description: 'Thinking + high effort' },
      { id: 'max', label: 'Max', chatTemplateKwargs: { thinking: true, reasoning_effort: 'max' }, description: 'Thinking + max effort' },
    ];
  }

  if (/deepseek/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { thinking: false }, description: 'Disable thinking' },
      { id: 'on', label: 'On', chatTemplateKwargs: { thinking: true }, description: 'Enable thinking' },
    ];
  }

  if (/qwen3|qwq/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default (thinking on)' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { enable_thinking: false }, description: 'Disable thinking' },
      { id: 'on', label: 'On', chatTemplateKwargs: { enable_thinking: true }, description: 'Enable thinking' },
    ];
  }

  if (/glm/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { enable_thinking: false, clear_thinking: true }, description: 'Disable thinking' },
      { id: 'on', label: 'On', chatTemplateKwargs: { enable_thinking: true, clear_thinking: false }, description: 'Enable thinking' },
    ];
  }

  if (/kimi/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { thinking: false }, description: 'Disable thinking' },
      { id: 'on', label: 'On', chatTemplateKwargs: { thinking: true }, description: 'Enable thinking' },
    ];
  }

  if (/minimax/.test(id)) {
    return [
      { id: 'auto', label: 'Auto', description: 'NIM default' },
      { id: 'off', label: 'Off', chatTemplateKwargs: { thinking_mode: 'disabled' }, description: 'Disable thinking' },
      { id: 'adaptive', label: 'Adaptive', chatTemplateKwargs: { thinking_mode: 'adaptive' }, description: 'Adaptive thinking' },
      { id: 'on', label: 'On', chatTemplateKwargs: { thinking_mode: 'enabled' }, description: 'Always think' },
    ];
  }

  return [
    { id: 'auto', label: 'Auto', description: 'NIM default' },
    { id: 'off', label: 'Off', chatTemplateKwargs: { enable_thinking: false }, description: 'Disable thinking' },
    { id: 'on', label: 'On', chatTemplateKwargs: { enable_thinking: true }, description: 'Enable thinking' },
  ];
}

function isNimProvider(provider) {
  const id = String(provider?.id || '').toLowerCase();
  const url = String(provider?.baseUrl || '').toLowerCase();
  return id === 'nvidia' || id === 'nim' || /integrate\.api\.nvidia\.com|nvidia\.com/.test(url);
}

export function getThinkingLevels(provider, model, meta = {}) {
  const id = String(model || '');
  const protocol = provider?.protocol;
  const reasoning = meta?.reasoning;
  const knownReasoning = REASONING_FAMILY_RE.test(id);
  if (protocol === 'anthropic' || CLAUDE_RE.test(id)) {
    return {
      supported: true,
      kind: 'anthropic',
      note: 'Anthropic extended thinking (budget_tokens). Temperature is locked to 1 while thinking.',
      levels: anthropicLevels(meta),
    };
  }

  if (protocol === 'google' || GEMINI_RE.test(id)) {
    return {
      supported: true,
      kind: 'google',
      note: 'Gemini thinkingConfig.thinkingBudget (0 disables, -1 is dynamic).',
      levels: googleLevels(id),
    };
  }

  if (isNimProvider(provider) && (reasoning || knownReasoning)) {
    return {
      supported: true,
      kind: 'nim',
      note: 'NVIDIA NIM chat_template_kwargs. Model families use different flags; unsupported flags are ignored by the server.',
      levels: nimLevels(id),
    };
  }

  if (EFFORT_RE.test(id) || (provider?.id === 'openai' && (reasoning || knownReasoning))) {
    return {
      supported: true,
      kind: 'effort',
      note: 'OpenAI reasoning_effort. Actual effort names depend on the model.',
      levels: effortLevels({ includeMinimal: /o3|o4|gpt-5|gpt5/i.test(id) }),
    };
  }

  if (provider?.id === 'openrouter' && (reasoning || knownReasoning)) {
    return {
      supported: true,
      kind: 'openrouter',
      note: 'OpenRouter reasoning.effort (gateway normalizes per model).',
      levels: effortLevels(),
    };
  }

  if (knownReasoning) {
    return {
      supported: true,
      kind: 'effort',
      note: 'Known reasoning family: sends reasoning_effort plus chat_template_kwargs where useful.',
      levels: effortLevels(),
    };
  }

  if (reasoning) {
    return {
      supported: true,
      kind: 'effort',
      note: 'Generic reasoning model: sends reasoning_effort (provider may ignore it).',
      levels: effortLevels(),
    };
  }

  return {
    supported: false,
    kind: 'none',
    note: 'This model does not advertise reasoning/thinking support. Use /model add to set reasoning=true manually.',
    levels: [{ id: 'off', label: 'Off', description: 'No thinking support advertised' }],
  };
}

export function thinkingKey(provider, model) {
  return `${provider?.id || '?'}:${model || '?'}`;
}

export function getThinkingSetting(config, provider, model) {
  return config?.thinkingLevels?.[thinkingKey(provider, model)] || 'auto';
}

export function setThinkingSetting(config, provider, model, levelId) {
  config.thinkingLevels = config.thinkingLevels || {};
  config.thinkingLevels[thinkingKey(provider, model)] = levelId;
  return levelId;
}

export function resolveThinkingLevel(info, levelId) {
  if (!info?.levels?.length) return null;
  return info.levels.find((l) => l.id === levelId) || info.levels[0];
}

// Shape consumed by the provider adapters.
export function thinkingRequestOptions(level) {
  if (!level || level.id === 'auto') return null;
  if (level.id === 'off' && !level.chatTemplateKwargs && !level.thinkingBudget) return { kind: 'off' };
  if (level.budgetTokens != null) return { kind: 'anthropic', budgetTokens: level.budgetTokens };
  if (level.thinkingBudget != null) return { kind: 'google', thinkingBudget: level.thinkingBudget };
  if (level.chatTemplateKwargs || level.reasoningEffort) {
    return {
      kind: 'nim',
      chatTemplateKwargs: level.chatTemplateKwargs || null,
      reasoningEffort: level.reasoningEffort || null,
    };
  }
  if (level.effort) return { kind: level.kind || 'effort', effort: level.effort };
  return null;
}

export function getActiveThinking(config, provider, model, meta) {
  const info = getThinkingLevels(provider, model, meta);
  const levelId = getThinkingSetting(config, provider, model);
  const level = resolveThinkingLevel(info, levelId);
  return { info, levelId, level, request: thinkingRequestOptions(level) };
}
