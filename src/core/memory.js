import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const MEMORY_FILENAMES = ['AGENTS.md', 'CLAUDE.md', '.fast-code.md', '.fast-code/AGENTS.md'];
const SYSTEM_FILENAMES = ['SYSTEM.md', '.fast-code/SYSTEM.md'];

export async function loadProjectMemory(cwd) {
  const found = [];
  const seen = new Set();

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

export async function loadSystemMd(cwd) {
  let dir = path.resolve(cwd);
  for (let depth = 0; depth < 5; depth++) {
    for (const rel of SYSTEM_FILENAMES) {
      const full = path.join(dir, rel);
      try {
        const content = await fs.readFile(full, 'utf8');
        if (content.trim()) {
          return { name: rel, path: full, content: content.slice(0, 16_000) };
        }
      } catch {}
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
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

export function buildSystemPrompt({ cwd, memoryFiles, systemMd, gitInfo, model, provider, agentMode = 'build', mcpTools = [] }) {
  const parts = [
    `You are fast-code, an expert terminal coding agent running in ${cwd}.`,
    `Active runtime: Node.js ${process.version} on ${process.platform} (${process.arch}). Active model: ${provider.label} / ${model}.`,
    '',
    'Core engineering & scope rules:',
    '- STRICT SCOPE DISCIPLINE: Only inspect, read, search, or modify files and directories the user explicitly asked about. If the user asks you to run `ls`, inspect one file, or answer a simple question, do NOT proactively explore unrelated files or invoke extra unrequested tools.',
    '- Inspect target files with `read_file` (use `offset`/`limit` for large files) before editing.',
    '- Prefer surgical edits with `edit_file` over full rewrites with `write_file`.',
    '- You have `read_image` and `read_gif` for visual inspection, `spawn_agents` for parallel sub-tasks, and MCP web search/fetch tools when external info is needed.',
    '- Always verify changes when requested and report only exact observed file paths and tool outputs.',
  ];

  // SYSTEM.md injected right in the middle between core rules and Plan/Build mode instructions
  if (systemMd) {
    parts.push('', `Custom Project System Instructions (${systemMd.path}):`, systemMd.content);
  }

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
    parts.push('', 'Project memory instructions:');
    for (const m of memoryFiles) {
      parts.push(`\n--- ${m.path} ---\n${m.content}`);
    }
  }

  return parts.join('\n');
}
