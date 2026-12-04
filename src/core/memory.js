import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MEMORY_FILENAMES = ['AGENTS.md', 'CLAUDE.md', '.fast-code.md', '.fast-code/AGENTS.md'];
const SYSTEM_FILENAMES = ['SYSTEM.md', '.fast-code/SYSTEM.md'];

// Large instruction files are kept whole up to these limits; past that we
// truncate and tell the model so it never silently loses the tail.
const MAX_SYSTEM_CHARS = 200_000;
const MAX_MEMORY_CHARS = 60_000;
const MAX_MEMORY_TOTAL_CHARS = 200_000;

function clip(content, limit) {
  const text = String(content ?? '').trim();
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n\n[... truncated: file is ${text.length} characters, showing the first ${limit} ...]`,
    truncated: true,
  };
}

async function readIfExists(full, limit) {
  try {
    const raw = await fs.readFile(full, 'utf8');
    if (!raw.trim()) return null;
    const { text, truncated } = clip(raw, limit);
    return { content: text, truncated, size: raw.length };
  } catch {
    return null;
  }
}

export async function loadProjectMemory(cwd) {
  const found = [];
  const seen = new Set();
  let total = 0;

  // Global instructions first, then ancestors from the filesystem root down to
  // the working directory so the closest file has the final word.
  const globalFile = path.join(os.homedir(), '.fast-code', 'AGENTS.md');
  const globalItem = await readIfExists(globalFile, MAX_MEMORY_CHARS);
  if (globalItem) {
    seen.add(globalFile);
    total += globalItem.content.length;
    found.push({ name: '~/.fast-code/AGENTS.md', path: globalFile, ...globalItem });
  }

  const dirs = [];
  let dir = path.resolve(cwd);
  for (let depth = 0; depth < 6; depth++) {
    dirs.unshift(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  for (const base of dirs) {
    const checks = await Promise.all(
      MEMORY_FILENAMES.map(async (rel) => {
        const full = path.join(base, rel);
        if (seen.has(full)) return null;
        const item = await readIfExists(full, MAX_MEMORY_CHARS);
        if (!item) return null;
        seen.add(full);
        return { name: rel, path: full, ...item };
      })
    );
    for (const item of checks) {
      if (!item) continue;
      const remaining = MAX_MEMORY_TOTAL_CHARS - total;
      if (remaining <= 0) break;
      if (item.content.length > remaining) {
        item.content = `${item.content.slice(0, remaining)}\n\n[... truncated: total project memory limit reached ...]`;
        item.truncated = true;
      }
      total += item.content.length;
      found.push(item);
    }
  }

  return found;
}

export async function loadSystemMd(cwd) {
  const candidates = [];

  let dir = path.resolve(cwd);
  const dirs = [];
  for (let depth = 0; depth < 6; depth++) {
    dirs.unshift(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Closest project file wins; the global ~/.fast-code/SYSTEM.md is the fallback.
  for (const base of [...dirs].reverse()) {
    for (const rel of SYSTEM_FILENAMES) candidates.push(path.join(base, rel));
  }
  candidates.push(path.join(os.homedir(), '.fast-code', 'SYSTEM.md'));

  const seen = new Set();
  for (const full of candidates) {
    if (seen.has(full)) continue;
    seen.add(full);
    const item = await readIfExists(full, MAX_SYSTEM_CHARS);
    if (item) return { name: path.basename(full), path: full, ...item };
  }
  return null;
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

/**
 * Re-read SYSTEM.md, AGENTS.md and git context from disk. Called at the start
 * of every turn so edits take effect without restarting the TUI.
 */
export async function refreshProjectContext(state) {
  const [memoryFiles, systemMd, gitInfo] = await Promise.all([
    loadProjectMemory(state.cwd).catch(() => state.memoryFiles),
    loadSystemMd(state.cwd).catch(() => state.systemMd),
    getQuickGitInfo(state.cwd).catch(() => state.gitInfo),
  ]);
  state.memoryFiles = memoryFiles || [];
  state.systemMd = systemMd || null;
  state.gitInfo = gitInfo || null;
  return state;
}

export function buildSystemPrompt({ cwd, memoryFiles = [], systemMd, gitInfo, model, provider, agentMode = 'build', mcpTools = [] }) {
  const parts = [
    `You are fast-code, an expert terminal coding agent running in ${cwd}.`,
    `Active runtime: Node.js ${process.version} on ${process.platform} (${process.arch}). Active model: ${provider.label} / ${model}.`,
  ];

  // SYSTEM.md is the operator's own system prompt: it goes first and wins over
  // the built-in defaults below.
  if (systemMd) {
    parts.push(
      '',
      `OPERATOR SYSTEM INSTRUCTIONS (from ${systemMd.path}${systemMd.truncated ? ', truncated' : ''}) — highest priority, follow them over the defaults below:`,
      systemMd.content
    );
  }

  parts.push(
    '',
    'Core engineering & scope rules:',
    '- STRICT SCOPE DISCIPLINE: Only inspect, read, search, or modify files and directories the user explicitly asked about. If the user asks you to run `ls`, inspect one file, or answer a simple question, do NOT proactively explore unrelated files or invoke extra unrequested tools.',
    '- Inspect target files with `read_file` (use `offset`/`limit` for large files) before editing.',
    '- Prefer surgical edits with `edit_file` over full rewrites with `write_file`.',
    '- You have `read_image` and `read_gif` for visual inspection, `spawn_agents` for parallel sub-tasks, and MCP web search/fetch tools when external info is needed.',
    '- Always verify changes when requested and report only exact observed file paths and tool outputs.'
  );

  parts.push('');
  if (agentMode === 'plan') {
    parts.push(
      'ACTIVE MODE: PLAN MODE (Read-Only Planning)',
      '- You are in PLAN mode. Write/edit/bash tools are disabled.',
      '- Do NOT write or save any plan file to disk. Write the complete, detailed step-by-step plan as normal markdown text directly in this chat so it stays right here in the conversation context.',
      '- Explore only what is relevant to the user request, then present files to modify, architecture, edge cases, and verification steps cleanly.'
    );
  } else {
    parts.push(
      'ACTIVE MODE: BUILD MODE (Execution & Implementation)',
      '- You are in BUILD mode with full file editing and shell tools enabled.',
      '- If a plan was discussed earlier in this conversation, follow it cleanly and verify changes.'
    );
  }

  if (mcpTools.length > 0) {
    parts.push('', `Connected MCP tools (${mcpTools.length}): ${mcpTools.map((t) => t.name).join(', ')}`);
  }

  if (gitInfo) {
    parts.push('', `Git context: branch \`${gitInfo.branch}\` (${gitInfo.dirtyCount} modified/untracked paths).`);
  }

  if (memoryFiles.length > 0) {
    parts.push('', 'Project memory instructions (later files are more specific and take precedence):');
    for (const m of memoryFiles) {
      parts.push(`\n--- ${m.path}${m.truncated ? ' (truncated)' : ''} ---\n${m.content}`);
    }
  }

  return parts.join('\n');
}
