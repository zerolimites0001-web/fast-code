import fsp from 'node:fs/promises';
import { APP_DIR, CACHE_PATH } from './paths.js';

export async function loadCache() {
  try {
    const raw = await fsp.readFile(CACHE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      updatedAt: parsed.updatedAt || {},
      providers: parsed.providers || {},
      openrouterCatalog: parsed.openrouterCatalog || null,
      modelsDev: parsed.modelsDev || null,
    };
  } catch {
    return { updatedAt: {}, providers: {}, openrouterCatalog: null };
  }
}

export async function saveCache(cache) {
  await fsp.mkdir(APP_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CACHE_PATH}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(cache), 'utf8');
  await fsp.rename(tmp, CACHE_PATH);
}
