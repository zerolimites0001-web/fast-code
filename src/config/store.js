import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = path.join(os.homedir(), '.fast-code');
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');
export const CACHE_PATH = path.join(CONFIG_DIR, 'models-cache.json');

const DEFAULT_CONFIG = {
  activeProvider: null,
  activeModel: null,
  permissionMode: 'ask', // 'ask' | 'auto-edit' | 'yolo'
  showThinking: true,
  temperature: 0.2,
  maxTokens: 8192,
  apiKeys: {},
  defaultModels: {},
  providerOverrides: {},
  customProviders: {},
  customModels: {},
  thinkingLevels: {},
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
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config) {
  await fsp.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CONFIG_PATH}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, CONFIG_PATH);
}

export async function loadCache() {
  try {
    const raw = await fsp.readFile(CACHE_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { updatedAt: {}, providers: {}, openrouterCatalog: null };
  }
}

export async function saveCache(cache) {
  await fsp.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CACHE_PATH}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(cache), 'utf8');
  await fsp.rename(tmp, CACHE_PATH);
}
