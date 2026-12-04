import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { APP_DIR, CONFIG_PATH } from './paths.js';

const DEFAULT_MCP_SERVERS = {
  exa: {
    id: 'exa',
    name: 'Exa Search',
    type: 'http',
    url: 'https://mcp.exa.ai/mcp',
    enabled: true,
    token: '',
    description: 'Exa web search & fetch (no login required)',
  },
  parallel: {
    id: 'parallel',
    name: 'Parallel Search',
    type: 'http',
    url: 'https://search.parallel.ai/mcp',
    enabled: true,
    token: '',
    description: 'Parallel web search & fetch (no login required)',
  },
};

const DEFAULT_CONFIG = {
  activeProvider: null,
  activeModel: null,
  permissionMode: 'ask', // 'ask' | 'auto-edit' | 'yolo'
  agentMode: 'build', // 'plan' | 'build'
  showThinking: true,
  temperature: 0.2,
  maxTokens: 8192,
  setupCompleted: false,
  apiKeys: {},
  defaultModels: {},
  providerOverrides: {},
  customProviders: {},
  customModels: {},
  thinkingLevels: {},
  mcpServers: { ...DEFAULT_MCP_SERVERS },
};

export function loadConfigSync() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      apiKeys: { ...DEFAULT_CONFIG.apiKeys, ...(parsed.apiKeys || {}) },
      defaultModels: { ...DEFAULT_CONFIG.defaultModels, ...(parsed.defaultModels || {}) },
      providerOverrides: { ...DEFAULT_CONFIG.providerOverrides, ...(parsed.providerOverrides || {}) },
      customProviders: { ...DEFAULT_CONFIG.customProviders, ...(parsed.customProviders || {}) },
      customModels: { ...DEFAULT_CONFIG.customModels, ...(parsed.customModels || {}) },
      thinkingLevels: { ...DEFAULT_CONFIG.thinkingLevels, ...(parsed.thinkingLevels || {}) },
      mcpServers: { ...DEFAULT_MCP_SERVERS, ...(parsed.mcpServers || {}) },
    };
  } catch {
    return { ...DEFAULT_CONFIG, mcpServers: { ...DEFAULT_MCP_SERVERS } };
  }
}

export async function saveConfig(config) {
  await fsp.mkdir(APP_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CONFIG_PATH}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, CONFIG_PATH);
}
