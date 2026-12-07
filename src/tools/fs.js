import fs from 'node:fs/promises';
import path from 'node:path';
import { globToRegex, loadIgnoreMatcher } from './ignore.js';
import { buildDiffLines } from '../utils/diff.js';

const MAX_READ_BYTES = 256 * 1024;
const MAX_GREP_MATCHES = 120;
const MAX_GLOB_RESULTS = 300;

export function resolveSafePath(cwd, target) {
  if (!target) return cwd;
  return path.isAbsolute(target) ? path.normalize(target) : path.resolve(cwd, target);
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export async function toolRead(args, cwd) {
  const filePath = resolveSafePath(cwd, args.path);
  const stat = await fs.stat(filePath);
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory: ${filePath}. Use ls instead.`);
  }
  if (stat.size > 4 * 1024 * 1024) {
    throw new Error(`File too large (${stat.size} bytes). Specify offset/limit or inspect via bash.`);
  }

  const buf = await fs.readFile(filePath);
  if (isBinaryBuffer(buf)) {
    return `Binary file (${stat.size} bytes): ${filePath}. Use read_image or read_gif if it is an image.`;
  }

  const text = buf.toString('utf8');
  const lines = text.split('\n');
  const offset = Math.max(1, Number(args.offset ?? args.start_line) || 1);
  const limit = Math.max(1, Math.min(2000, Number(args.limit) || (args.end_line ? Number(args.end_line) - offset + 1 : 300)));
  const end = Math.min(lines.length, offset + limit - 1);

  const slice = [];
  let bytes = 0;
  for (let i = offset - 1; i < end; i++) {
    const formatted = `${String(i + 1).padStart(5)} | ${lines[i]}`;
    bytes += formatted.length + 1;
    if (bytes > MAX_READ_BYTES) {
      slice.push(`... [truncated at ${MAX_READ_BYTES} bytes, read lines ${offset}-${i}]`);
      break;
    }
    slice.push(formatted);
  }

  const moreHint = end < lines.length ? ` (next offset: ${end + 1})` : '';
  const header = `File: ${filePath} (${lines.length} total lines, showing ${offset}-${end}${moreHint})`;
  return `${header}\n${slice.join('\n')}`;
}

export async function toolWrite(args, cwd) {
  const filePath = resolveSafePath(cwd, args.path);
  let before = '';
  let existed = false;
  try {
    before = await fs.readFile(filePath, 'utf8');
    existed = true;
  } catch {
    existed = false;
  }

  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, args.content ?? '', 'utf8');
  const lineCount = (args.content ?? '').split('\n').length;
  return {
    output: `${existed ? 'Updated' : 'Created'} ${filePath} (${lineCount} lines)`,
    // New files also have a diff: every line is an addition, highlighted green in the TUI.
    diffLines: buildDiffLines(existed ? before : '', args.content ?? '', 14),
  };
}

export async function toolEdit(args, cwd) {
  const filePath = resolveSafePath(cwd, args.path);
  const before = await fs.readFile(filePath, 'utf8');
  const target = args.old_text;
  const replacement = args.new_text ?? '';

  if (!target) {
    throw new Error('old_text must be non-empty');
  }

  const first = before.indexOf(target);
  if (first === -1) {
    throw new Error(`old_text not found in ${filePath}`);
  }

  let after;
  if (args.replace_all) {
    after = before.split(target).join(replacement);
  } else {
    const second = before.indexOf(target, first + target.length);
    if (second !== -1) {
      throw new Error(
        `old_text matched multiple locations in ${filePath}. Provide more surrounding context or set replace_all: true.`
      );
    }
    after = before.slice(0, first) + replacement + before.slice(first + target.length);
  }

  await fs.writeFile(filePath, after, 'utf8');
  return {
    output: `Edited ${filePath} cleanly`,
    diffLines: buildDiffLines(before, after, 14),
  };
}

export async function toolLs(args, cwd) {
  const dirPath = resolveSafePath(cwd, args.path || '.');
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const lines = [];
  for (const ent of entries.slice(0, 250)) {
    if (ent.isDirectory()) {
      lines.push(`${ent.name}/`);
    } else {
      let sizeStr = '';
      try {
        const st = await fs.stat(path.join(dirPath, ent.name));
        sizeStr = ` (${st.size}B)`;
      } catch {}
      lines.push(`${ent.name}${sizeStr}`);
    }
  }
  if (entries.length > 250) {
    lines.push(`... (${entries.length - 250} more entries)`);
  }
  return lines.join('\n') || '(empty directory)';
}

async function walkFiles(rootDir, isIgnored, limit = 5000) {
  const results = [];
  const stack = [''];

  while (stack.length > 0 && results.length < limit) {
    const rel = stack.pop();
    const abs = rel ? path.join(rootDir, rel) : rootDir;
    let entries;
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const childRel = rel ? path.join(rel, ent.name) : ent.name;
      const isDir = ent.isDirectory();
      if (isIgnored(childRel, isDir)) continue;
      if (isDir) {
        stack.push(childRel);
      } else if (ent.isFile()) {
        results.push(childRel.split(path.sep).join('/'));
        if (results.length >= limit) break;
      }
    }
  }
  return results;
}

export async function toolGlob(args, cwd) {
  const rootDir = resolveSafePath(cwd, args.path || '.');
  const isIgnored = loadIgnoreMatcher(rootDir);
  const re = globToRegex(args.pattern || '**/*');
  const all = await walkFiles(rootDir, isIgnored, 8000);
  const matched = [];
  for (const f of all) {
    if (re.test(f)) {
      matched.push(f);
      if (matched.length >= MAX_GLOB_RESULTS) break;
    }
  }
  matched.sort();
  if (!matched.length) return `No files matched pattern: ${args.pattern}`;
  const suffix = matched.length >= MAX_GLOB_RESULTS ? `\n... (capped at ${MAX_GLOB_RESULTS} matches)` : '';
  return matched.join('\n') + suffix;
}

export async function toolGrep(args, cwd) {
  const rootDir = resolveSafePath(cwd, args.path || '.');
  const pattern = args.pattern;
  if (!pattern) throw new Error('pattern is required');

  const flags = args.case_insensitive ? 'i' : '';
  const regex = args.literal
    ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
    : new RegExp(pattern, flags);

  const fileFilter = args.glob ? globToRegex(args.glob) : null;
  const isIgnored = loadIgnoreMatcher(rootDir);

  let files = [];
  const st = await fs.stat(rootDir);
  if (st.isFile()) {
    files = [path.basename(rootDir)];
  } else {
    files = await walkFiles(rootDir, isIgnored, 5000);
  }

  const hits = [];
  const baseDir = st.isFile() ? path.dirname(rootDir) : rootDir;

  for (const rel of files) {
    if (fileFilter && !fileFilter.test(rel)) continue;
    const abs = path.join(baseDir, rel);
    let buf;
    try {
      const fst = await fs.stat(abs);
      if (fst.size > 1024 * 1024) continue;
      buf = await fs.readFile(abs);
    } catch {
      continue;
    }
    if (isBinaryBuffer(buf)) continue;

    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        const lineText = lines[i].length > 240 ? lines[i].slice(0, 240) + '...' : lines[i];
        hits.push(`${rel}:${i + 1}: ${lineText}`);
        if (hits.length >= MAX_GREP_MATCHES) {
          return hits.join('\n') + `\n... (capped at ${MAX_GREP_MATCHES} matches)`;
        }
      }
    }
  }

  return hits.length ? hits.join('\n') : `No matches for /${pattern}/`;
}
