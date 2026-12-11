import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatDateTimeContext } from '../utils/date-time.js';

const execFileAsync = promisify(execFile);
const MEMORY_FILENAMES = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', '.fast-code.md', '.fast-code/AGENTS.md', '.fast-code/MEMORY.md'];

export async function loadProjectMemory(cwd) {
  const found = [];
  const seen = new Set();
  for (const name of ['AGENTS.md', 'MEMORY.md']) {
    const full = path.join(os.homedir(), '.fast-code', name);
    try {
      const content = await fs.readFile(full, 'utf8');
      found.push({ name: `~/.fast-code/${name}`, path: full, content: content.slice(0, 12_000) });
      seen.add(full);
    } catch {}
  }

  // Walk up to 4 levels or git root to find project instructions without blocking.
  let dir = path.resolve(cwd);
  for (let depth = 0; depth < 5; depth++) {
    const checks = await Promise.all(
      MEMORY_FILENAMES.map(async (rel) => {
        const full = path.join(dir, rel);
        if (seen.has(full)) return null;
        try {
          const content = await fs.readFile(full, 'utf8');
          seen.add(full);
          return { name: rel, path: full, content: content.slice(0, 12_000) };
        } catch {
          return null;
        }
      })
    );
    for (const item of checks) {
      if (item) found.push(item);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return found;
}

export async function getQuickGitInfo(cwd) {
  try {
    await fs.access(path.join(cwd, '.git'));
  } catch {
    return null;
  }
  try {
    const [{ stdout: branch }, { stdout: status }] = await Promise.all([
      execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 800 }),
      execFileAsync('git', ['status', '--short'], { cwd, timeout: 800 }),
    ]);
    return {
      branch: branch.trim(),
      dirtyCount: status.trim() ? status.trim().split('\n').length : 0,
    };
  } catch {
    return null;
  }
}

export function buildSystemPrompt({ cwd, memoryFiles, gitInfo, model, provider, now = new Date(), timeZone }) {
  const parts = [
    `You are fast-code, an expert terminal coding agent running in ${cwd}.`,
    `Current project working directory (absolute path): ${path.resolve(cwd)}. Resolve relative file paths and shell commands from this directory unless the user explicitly asks for another location.`,
    `Current date and time (live system clock): ${formatDateTimeContext(now, timeZone)}. Use this as authoritative context for dates and relative-time questions; if exact current time matters later, check the OS clock again.`,
    `Active runtime: Node.js ${process.version} on ${process.platform} (${process.arch}). Active model: ${provider.label} / ${model}.`,
    '',
    'Core engineering guidelines:',
    '- Inspect existing files with `ls`, `glob`, `grep`, and `read` before modifying code.',
    '- Prefer surgical edits with `edit` over full rewrites with `write` when updating existing files.',
    '- Verify your changes by running relevant tests or syntax checks with `bash` whenever possible.',
    '- Be concise, accurate, and cite exact file paths and observed outputs only.',
    '- Never fabricate command outputs or test results.',
    '- At the start of every user turn, search/review all currently loaded global and project memory before answering or acting; reload or read it if missing or potentially stale.',
  ];

  if (gitInfo) {
    parts.push('', `Git context: branch \`${gitInfo.branch}\` (${gitInfo.dirtyCount} modified/untracked paths).`);
  }

  if (memoryFiles.length > 0) {
    parts.push('', 'Project memory instructions:');
    for (const m of memoryFiles) {
      parts.push(`\n--- ${m.path} ---\n${m.content}`);
    }
  }

  return parts.join('\n');
}
