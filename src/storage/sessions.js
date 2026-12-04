import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SESSIONS_DIR, SESSIONS_INDEX_PATH } from './paths.js';

export function createSessionRecord({ cwd, providerId, model, title = '' }) {
  const now = Date.now();
  const id = `${new Date(now).toISOString().slice(0, 10)}_${crypto.randomBytes(4).toString('hex')}`;
  return {
    id,
    title: title || 'New session',
    cwd,
    providerId,
    model,
    createdAt: now,
    updatedAt: now,
    usage: { inputTokens: 0, outputTokens: 0, contextTokens: 0, costUsd: 0, turns: 0 },
    messages: [],
  };
}

export function deriveSessionTitle(messages, fallback = 'New session') {
  const firstUser = messages.find((m) => m.role === 'user' && m.content && !m.content.startsWith('[Compacted'));
  if (!firstUser) return fallback;
  const clean = String(firstUser.content).replace(/\s+/g, ' ').trim();
  return clean.length > 52 ? clean.slice(0, 49) + '...' : clean || fallback;
}

function summarizeSession(s) {
  return {
    id: s.id,
    title: s.title || 'Untitled',
    cwd: s.cwd || '',
    providerId: s.providerId || '',
    model: s.model || '',
    createdAt: s.createdAt || 0,
    updatedAt: s.updatedAt || 0,
    messageCount: Array.isArray(s.messages) ? s.messages.length : s.messageCount || 0,
    usage: s.usage || { inputTokens: 0, outputTokens: 0, contextTokens: 0, costUsd: 0, turns: 0 },
  };
}

async function readIndex() {
  try {
    const raw = await fsp.readFile(SESSIONS_INDEX_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function writeIndex(indexObj) {
  await fsp.mkdir(path.dirname(SESSIONS_INDEX_PATH), { recursive: true, mode: 0o700 });
  const tmp = `${SESSIONS_INDEX_PATH}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(indexObj), 'utf8');
  await fsp.rename(tmp, SESSIONS_INDEX_PATH);
}

export async function saveSession(session) {
  await fsp.mkdir(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  session.updatedAt = Date.now();
  if (!session.title || session.title === 'New session') {
    session.title = deriveSessionTitle(session.messages);
  }
  const target = path.join(SESSIONS_DIR, `${session.id}.json`);
  const tmp = `${target}.tmp.${process.pid}`;
  await fsp.writeFile(tmp, JSON.stringify(session), 'utf8');
  await fsp.rename(tmp, target);

  // Update lightweight index so /sessions stays <2ms even with huge histories
  const idx = (await readIndex()) || {};
  idx[session.id] = summarizeSession(session);
  await writeIndex(idx).catch(() => {});
  return target;
}

export async function loadSession(sessionId) {
  const safeId = path.basename(sessionId).replace(/\.json$/, '');
  const raw = await fsp.readFile(path.join(SESSIONS_DIR, `${safeId}.json`), 'utf8');
  return JSON.parse(raw);
}

export async function deleteSession(sessionId) {
  const safeId = path.basename(sessionId).replace(/\.json$/, '');
  await fsp.unlink(path.join(SESSIONS_DIR, `${safeId}.json`));
  const idx = await readIndex();
  if (idx && idx[safeId]) {
    delete idx[safeId];
    await writeIndex(idx).catch(() => {});
  }
}

export async function listSessions(limit = 50) {
  const cachedIdx = await readIndex();
  if (cachedIdx) {
    return Object.values(cachedIdx)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, limit);
  }

  // Fallback: build index once from directory
  let files;
  try {
    files = await fsp.readdir(SESSIONS_DIR);
  } catch {
    return [];
  }
  const jsonFiles = files.filter((f) => f.endsWith('.json'));
  const rebuilt = {};
  await Promise.all(
    jsonFiles.map(async (f) => {
      try {
        const raw = await fsp.readFile(path.join(SESSIONS_DIR, f), 'utf8');
        const s = JSON.parse(raw);
        if (s?.id) rebuilt[s.id] = summarizeSession(s);
      } catch {}
    })
  );
  if (Object.keys(rebuilt).length > 0) {
    await writeIndex(rebuilt).catch(() => {});
  }
  return Object.values(rebuilt)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, limit);
}

export async function getLatestSessionForCwd(cwd) {
  const all = await listSessions(50);
  const exact = all.find((s) => s.cwd === cwd && s.messageCount > 0);
  const chosen = exact || all.find((s) => s.messageCount > 0);
  if (!chosen) return null;
  return loadSession(chosen.id);
}
