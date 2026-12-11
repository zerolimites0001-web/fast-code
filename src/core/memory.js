import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatDateTimeContext } from '../utils/date-time.js';

const execFileAsync = promisify(execFile);

const MEMORY_FILENAMES = ['AGENTS.md', 'CLAUDE.md', 'MEMORY.md', '.fast-code.md', '.fast-code/AGENTS.md', '.fast-code/MEMORY.md'];
const SYSTEM_FILENAMES = ['.fast-code/SYSTEM.md', 'SYSTEM.md'];

// Instruction files are never truncated: the whole file is sent to the model.
async function readIfExists(full) {
  try {
    const raw = await fs.readFile(full, 'utf8');
    if (!raw.trim()) return null;
    return { content: raw.trim(), truncated: false, size: raw.length };
  } catch {
    return null;
  }
}

export async function loadProjectMemory(cwd) {
  const found = [];
  const seen = new Set();

  // Global instructions first, then ancestors from the filesystem root down to
  // the working directory so the closest file has the final word.
  for (const name of ['AGENTS.md', 'MEMORY.md']) {
    const globalFile = path.join(os.homedir(), '.fast-code', name);
    const globalItem = await readIfExists(globalFile);
    if (globalItem) {
      seen.add(globalFile);
      found.push({ name: `~/.fast-code/${name}`, path: globalFile, ...globalItem });
    }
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
        const item = await readIfExists(full);
        if (!item) return null;
        seen.add(full);
        return { name: rel, path: full, ...item };
      })
    );
    for (const item of checks) {
      if (item) found.push(item);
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
    const item = await readIfExists(full);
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

export function buildSystemPrompt({ cwd, memoryFiles = [], systemMd, gitInfo, model, provider, agentMode = 'build', mcpTools = [], now = new Date(), timeZone }) {
  const parts = [
    `You are fast-code, an expert terminal coding agent running in ${cwd}.`,
    `Current project working directory (absolute path): ${path.resolve(cwd)}. Resolve relative file paths and shell commands from this directory unless the user explicitly asks for another location.`,
    `Current date and time (live system clock): ${formatDateTimeContext(now, timeZone)}. Use this as authoritative context for dates and relative-time questions; if exact current time matters later, check the OS clock again.`,
    `Active runtime: Node.js ${process.version} on ${process.platform} (${process.arch}). Active model: ${provider.label} / ${model}.`,
  ];

  // SYSTEM.md is the operator's own system prompt: it goes first and wins over
  // the built-in defaults below.
  if (systemMd) {
    parts.push(
      '',
      `OPERATOR SYSTEM INSTRUCTIONS (from ${systemMd.path}) — highest priority, follow them over the defaults below:`,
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
    '- Always verify changes when requested and report only exact observed file paths and tool outputs.',
    '- At the start of every user turn, search/review the current project and global memory already included in this prompt; if memory is missing or may have changed, use manage_memory with action=read before deciding. Re-read memory before editing it.',
    '- Images sent with /attach are already included visually in that user message. Inspect those attached pixels directly; do not call read_image/read_gif on the same files again unless the visual payload is missing or more metadata is explicitly needed.'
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
      parts.push(`\n--- ${m.path} ---\n${m.content}`);
    }
  }

  return parts.join('\n');
}
