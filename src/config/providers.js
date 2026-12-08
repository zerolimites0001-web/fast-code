// Built-in provider definitions + custom provider builder.

export const BUILTIN_PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    envKeys: ['ANTHROPIC_API_KEY'],
    defaultModel: 'claude-sonnet-4-20250514',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'Native Anthropic Messages API (prompt caching + thinking signature aware)',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    envKeys: ['OPENAI_API_KEY'],
    defaultModel: 'gpt-4.1',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'OpenAI Chat Completions API',
  },
  google: {
    id: 'google',
    label: 'Google Gemini',
    protocol: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envKeys: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    defaultModel: 'gemini-2.5-flash',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'Native Gemini REST API (streamGenerateContent + thoughtSignature preservation)',
  },
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    envKeys: ['NVIDIA_API_KEY', 'NVAPI_KEY'],
    defaultModel: 'deepseek-ai/deepseek-v3.2',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'NVIDIA NIM (build.nvidia.com) OpenAI-compatible endpoint',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    envKeys: ['DEEPSEEK_API_KEY'],
    defaultModel: 'deepseek-chat',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'DeepSeek API (supports reasoning_content for R1/reasoner)',
  },
  kilo: {
    id: 'kilo',
    label: 'Kilo AI Gateway',
    protocol: 'openai',
    baseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    envKeys: ['KILO_API_KEY'],
    defaultModel: 'kilo-auto/free',
    modelsEndpoint: '/models',
    requiresKey: false,
    notes: 'OpenAI-compatible Kilo Gateway with public models and anonymous free-model access',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKeys: ['OPENROUTER_API_KEY'],
    defaultModel: 'anthropic/claude-sonnet-4',
    modelsEndpoint: '/models',
    requiresKey: true,
    extraHeaders: {
      'HTTP-Referer': 'https://github.com/fast-code-cli',
      'X-Title': 'fast-code',
    },
    notes: 'OpenRouter unified gateway with live context & pricing metadata',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKeys: ['GROQ_API_KEY'],
    defaultModel: 'llama-3.3-70b-versatile',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'Groq LPU ultra-fast inference',
  },
  xai: {
    id: 'xai',
    label: 'xAI (Grok)',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    envKeys: ['XAI_API_KEY'],
    defaultModel: 'grok-3-beta',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'xAI Grok API',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    envKeys: ['MISTRAL_API_KEY'],
    defaultModel: 'devstral-small-latest',
    modelsEndpoint: '/models',
    requiresKey: true,
    notes: 'Mistral AI API',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (Local)',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    envKeys: ['OLLAMA_API_KEY'],
    defaultModel: 'qwen2.5-coder:14b',
    modelsEndpoint: '/models',
    requiresKey: false,
    notes: 'Local Ollama OpenAI-compatible server',
  },
};

export function resolveProvider(providerId, config) {
  const custom = config?.customProviders?.[providerId];
  if (custom) {
    return {
      id: providerId,
      label: custom.label || providerId,
      protocol: custom.protocol || 'openai',
      baseUrl: (custom.baseUrl || '').replace(/\/+$/, ''),
      envKeys: Array.isArray(custom.envKeys) ? custom.envKeys : custom.envKey ? [custom.envKey] : [],
      defaultModel: custom.defaultModel || '',
      modelsEndpoint: custom.modelsEndpoint || '/models',
      requiresKey: custom.requiresKey ?? true,
      extraHeaders: custom.extraHeaders || {},
      isCustom: true,
      notes: custom.notes || 'Custom provider',
    };
  }
  const base = BUILTIN_PROVIDERS[providerId];
  if (!base) return null;
  const override = config?.providerOverrides?.[providerId];
  return override
    ? {
        ...base,
        ...override,
        baseUrl: (override.baseUrl || base.baseUrl).replace(/\/+$/, ''),
      }
    : base;
}

export function listAllProviders(config) {
  const list = Object.keys(BUILTIN_PROVIDERS).map((id) => resolveProvider(id, config));
  for (const id of Object.keys(config?.customProviders || {})) {
    if (!BUILTIN_PROVIDERS[id]) {
      list.push(resolveProvider(id, config));
    }
  }
  return list;
}

export function resolveApiKey(provider, config) {
  if (!provider) return '';
  const stored = config?.apiKeys?.[provider.id];
  if (stored) return stored;
  for (const k of provider.envKeys || []) {
    if (process.env[k]) return process.env[k];
  }
  return '';
}

export function detectInitialProvider(config) {
  if (config?.activeProvider && resolveProvider(config.activeProvider, config)) {
    return config.activeProvider;
  }
  // Auto-detect from configured env vars / saved keys for instant out-of-the-box UX
  for (const id of ['anthropic', 'google', 'openai', 'kilo', 'nvidia', 'deepseek', 'openrouter', 'groq', 'xai', 'mistral']) {
    const p = resolveProvider(id, config);
    if (resolveApiKey(p, config)) return id;
  }
  return 'openai';
}
