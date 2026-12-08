import fs from 'node:fs/promises';
import path from 'node:path';

function parseToken(text, cursor) {
  let tokenStart = 0;
  let quote = null;
  let escaped = false;
  for (let index = 0; index < cursor; index++) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) tokenStart = index + 1;
  }
  const raw = text.slice(tokenStart, cursor);
  const quoteChar = raw.startsWith('"') || raw.startsWith("'") ? raw[0] : '';
  let value = quoteChar ? raw.slice(1) : raw;
  if (!quote && quoteChar && value.endsWith(quoteChar)) value = value.slice(0, -1);
  return { tokenStart, raw, value, quoteChar, quoteOpen: Boolean(quote) };
}

function isAttachCommand(text, tokenStart) {
  return /^\s*\/(?:attach|image|img)\s/i.test(text.slice(0, tokenStart));
}

function isPathLike(value, attachContext) {
  return attachContext || value.startsWith('/') || value.startsWith('~/') || value.startsWith('./') || value.startsWith('../') || value.includes('/') || value.includes('\\');
}

export async function findPathCompletions(text, cursor, cwd, home = process.env.HOME || '') {
  const token = parseToken(text, cursor);
  const attachContext = isAttachCommand(text, token.tokenStart);
  if (!token.value || !isPathLike(token.value, attachContext)) return { ...token, matches: [] };

  const tilde = token.value === '~' || token.value.startsWith('~/');
  const expanded = tilde ? path.join(home, token.value.slice(1)) : token.value;
  const endsInSlash = /[\\/]$/.test(expanded);
  const typedDir = endsInSlash ? expanded : path.dirname(expanded);
  const prefix = endsInSlash ? '' : path.basename(expanded);
  const directory = path.resolve(cwd, typedDir || '.');
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return { ...token, matches: [] };
  }

  const matches = entries
    .filter((entry) => entry.name.startsWith(prefix))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 80)
    .map((entry) => {
      const isDirectory = entry.isDirectory();
      const fullPath = path.join(directory, entry.name);
      let value;
      if (tilde) {
        const relative = path.relative(home, fullPath).split(path.sep).join('/');
        value = `~/${relative}`;
      } else if (path.isAbsolute(expanded)) {
        value = fullPath;
      } else {
        const relativeDir = endsInSlash ? expanded : path.dirname(expanded);
        const normalizedDir = relativeDir === '.' ? (expanded.startsWith('./') ? '.' : '') : relativeDir.replace(/[\\]+/g, '/').replace(/\/$/, '');
        value = `${normalizedDir ? `${normalizedDir}/` : ''}${entry.name}`;
      }
      if (isDirectory) value += '/';
      return { value, name: entry.name, isDirectory };
    });

  return { ...token, matches };
}
