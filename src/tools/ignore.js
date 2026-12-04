import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_IGNORES = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.turbo',
  '.cache',
]);

export function loadIgnoreMatcher(rootDir) {
  const patterns = [];
  try {
    const raw = fs.readFileSync(path.join(rootDir, '.gitignore'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
      patterns.push(gitignoreToRegex(trimmed));
    }
  } catch {
    // No .gitignore
  }

  return function isIgnored(relPath, isDir) {
    const base = path.basename(relPath);
    if (DEFAULT_IGNORES.has(base)) return true;
    const normalized = relPath.split(path.sep).join('/');
    for (const { re, dirOnly } of patterns) {
      if (dirOnly && !isDir) continue;
      if (re.test(normalized) || re.test(base)) return true;
    }
    return false;
  };
}

function gitignoreToRegex(pattern) {
  let dirOnly = false;
  let p = pattern;
  if (p.endsWith('/')) {
    dirOnly = true;
    p = p.slice(0, -1);
  }
  const anchored = p.startsWith('/');
  if (anchored) p = p.slice(1);

  const escaped = p
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '<<<DS>>>')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/<<<DS>>>/g, '.*');

  const re = anchored ? new RegExp(`^${escaped}(?:/.*)?$`) : new RegExp(`(?:^|/)${escaped}(?:/.*)?$`);
  return { re, dirOnly };
}

export function globToRegex(glob) {
  const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  let reStr = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          reStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        reStr += '.*';
        i += 2;
        continue;
      }
      reStr += '[^/]*';
      i++;
    } else if (ch === '?') {
      reStr += '[^/]';
      i++;
    } else if (ch === '{') {
      const close = normalized.indexOf('}', i);
      if (close !== -1) {
        const inner = normalized
          .slice(i + 1, close)
          .split(',')
          .map((s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&'))
          .join('|');
        reStr += `(?:${inner})`;
        i = close + 1;
      } else {
        reStr += '\\{';
        i++;
      }
    } else {
      reStr += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  reStr += '$';
  return new RegExp(reStr);
}
