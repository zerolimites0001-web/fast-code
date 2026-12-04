#!/usr/bin/env node
// Zero-dependency syntax check for every JavaScript file in the project.
// Usage: npm run check
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TARGETS = ['bin', 'src', 'scripts'];
const SKIP = new Set(['node_modules', '.git']);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full, out);
    else if (entry.endsWith('.js') || entry.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const files = TARGETS.map((dir) => join(ROOT, dir)).filter((dir) => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}).flatMap((dir) => walk(dir));

if (files.length === 0) {
  console.error('No JavaScript files found to check.');
  process.exit(1);
}

const failures = [];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) failures.push({ file, output: (result.stderr || result.stdout || '').trim() });
}

const label = (file) => relative(ROOT, file);

if (failures.length > 0) {
  for (const { file, output } of failures) {
    console.error(`✗ ${label(file)}`);
    if (output) console.error(output.replace(/^/gm, '    '));
  }
  console.error(`\n${failures.length} of ${files.length} file(s) failed the syntax check.`);
  process.exit(1);
}

console.log(`✓ ${files.length} JavaScript files passed the syntax check.`);
