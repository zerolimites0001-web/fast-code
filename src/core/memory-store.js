import fs from 'node:fs/promises';
import path from 'node:path';

export const MEMORY_TOPICS = {
  project: 'Project Overview',
  architecture: 'Architecture',
  commands: 'Commands and Workflows',
  conventions: 'Conventions and Invariants',
  decisions: 'Decisions and Rationale',
  preferences: 'User Preferences',
  pitfalls: 'Pitfalls and Recovery',
  questions: 'Open Questions',
};

const MAX_MEMORY_BYTES = 100_000;
const DEFAULT_MEMORY_TEMPLATE = `# Permanent Memory\n\n> Curated, durable repository notes. Keep facts concise, deduplicated, and current. Never store secrets or temporary task chatter.\n\n${Object.values(MEMORY_TOPICS).map((title) => `## ${title}\n- (add verified, reusable facts here)`).join('\n\n')}\n`;

function isMemoryFileName(name) {
  return name.toLowerCase() === 'memory.md';
}

export async function resolveMemoryFile(cwd) {
  let dir = path.resolve(cwd);
  let repoRoot = dir;
  while (true) {
    try {
      await fs.access(path.join(dir, '.git'));
      repoRoot = dir;
      break;
    } catch {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  dir = path.resolve(cwd);
  while (true) {
    const hiddenCandidate = path.join(dir, '.fast-code', 'MEMORY.md');
    try {
      if ((await fs.stat(hiddenCandidate)).isFile()) return hiddenCandidate;
    } catch {}

    const legacyCandidate = path.join(dir, 'MEMORY.md');
    try {
      if (isMemoryFileName(path.basename(legacyCandidate)) && (await fs.stat(legacyCandidate)).isFile()) return legacyCandidate;
    } catch {}
    if (dir === repoRoot) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.join(repoRoot, '.fast-code', 'MEMORY.md');
}

async function ensureMemoryFile(filePath) {
  try {
    const content = await fs.readFile(filePath, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > MAX_MEMORY_BYTES) throw new Error(`MEMORY.md is larger than ${MAX_MEMORY_BYTES} bytes; trim it before editing through the memory tool.`);
    return content;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, DEFAULT_MEMORY_TEMPLATE, { encoding: 'utf8', flag: 'wx' }).catch((writeError) => {
      if (writeError.code !== 'EEXIST') throw writeError;
    });
    return fs.readFile(filePath, 'utf8');
  }
}

function normalizeEntry(value) {
  return String(value || '').replace(/\s+/g, ' ').replace(/^[-*]\s*/, '').trim().slice(0, 1000);
}

function containsLikelySecret(text) {
  return /(?:api[_ -]?key|access[_ -]?token|password|passwd|secret|private[_ -]?key)\s*[:=]\s*\S+/i.test(text)
    || /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,})\b/.test(text);
}

function findSectionBounds(lines, heading) {
  const title = `## ${heading}`;
  const start = lines.findIndex((line) => line.trim() === title);
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index++) {
    if (/^##\s+/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return { start, end };
}

async function atomicWrite(filePath, content) {
  if (Buffer.byteLength(content, 'utf8') > MAX_MEMORY_BYTES) throw new Error(`Memory update exceeds ${MAX_MEMORY_BYTES} bytes. Remove or consolidate older notes first.`);
  const temporary = `${filePath}.tmp.${process.pid}`;
  await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporary, filePath);
}

export async function managePermanentMemory(cwd, args = {}) {
  const filePath = await resolveMemoryFile(cwd);
  const content = await ensureMemoryFile(filePath);
  const action = args.action || 'read';
  if (action === 'read') return { output: `${filePath}\n${content}`, isError: false };

  const heading = MEMORY_TOPICS[args.topic];
  if (!heading) return { output: `Unknown memory topic: ${args.topic || '(missing)'}. Choose: ${Object.keys(MEMORY_TOPICS).join(', ')}.`, isError: true };
  const lines = content.split('\n');
  let bounds = findSectionBounds(lines, heading);
  if (!bounds) {
    if (action !== 'add') return { output: `MEMORY.md has no “${heading}” section yet.`, isError: true };
    if (lines.at(-1) !== '') lines.push('');
    lines.push(`## ${heading}`, '- (add verified, reusable facts here)');
    bounds = findSectionBounds(lines, heading);
  }

  if (action === 'add') {
    const entry = normalizeEntry(args.entry);
    if (!entry) return { output: 'A non-empty memory entry is required.', isError: true };
    if (containsLikelySecret(entry)) return { output: 'Refusing to store text that looks like a credential or secret in permanent memory.', isError: true };
    const section = lines.slice(bounds.start + 1, bounds.end);
    if (section.some((line) => line.trim() === `- ${entry}`)) return { output: `That note is already present in MEMORY.md → ${heading}.`, isError: false };
    const placeholder = section.findIndex((line) => /^\s*-\s*\((?:add|only|record)\b/i.test(line));
    if (placeholder >= 0) section.splice(placeholder, 1);
    section.push(`- ${entry}`);
    lines.splice(bounds.start + 1, bounds.end - bounds.start - 1, ...section);
    await atomicWrite(filePath, lines.join('\n'));
    return { output: `Saved permanent note in ${filePath} → ${heading}: ${entry}`, isError: false };
  }

  const oldEntry = normalizeEntry(args.old_entry);
  if (!oldEntry) return { output: `${action} requires old_entry so the exact note can be targeted safely.`, isError: true };
  const sectionLines = lines.slice(bounds.start + 1, bounds.end);
  const exactLine = `- ${oldEntry}`;
  const index = sectionLines.findIndex((line) => line.trim() === exactLine);
  if (index < 0) return { output: `Could not find that exact note under MEMORY.md → ${heading}.`, isError: true };

  if (action === 'remove') {
    sectionLines.splice(index, 1);
    if (!sectionLines.some((line) => line.trim() && !/^\s*<!--/.test(line))) {
      sectionLines.splice(0, sectionLines.length, '- (add verified, reusable facts here)');
    }
  } else if (action === 'replace') {
    const entry = normalizeEntry(args.entry);
    if (!entry) return { output: 'A non-empty replacement entry is required.', isError: true };
    if (containsLikelySecret(entry)) return { output: 'Refusing to store text that looks like a credential or secret in permanent memory.', isError: true };
    sectionLines[index] = `- ${entry}`;
  } else {
    return { output: `Unknown memory action: ${action}. Choose read, add, replace, or remove.`, isError: true };
  }

  lines.splice(bounds.start + 1, bounds.end - bounds.start - 1, ...sectionLines);
  await atomicWrite(filePath, lines.join('\n'));
  return { output: `${action === 'remove' ? 'Removed' : 'Updated'} a note in ${filePath} → ${heading}.`, isError: false };
}
