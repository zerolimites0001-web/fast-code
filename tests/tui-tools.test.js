import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderPermissionBar, renderTranscript } from '../src/tui/components.js';
import { parseKeySequence } from '../src/tui/keys.js';
import { stripAnsi } from '../src/utils/format.js';
import { buildDiffLines } from '../src/utils/diff.js';
import { toolWrite } from '../src/tools/fs.js';

const renderTool = (item) => renderTranscript({ items: [item], width: 92, showThinking: false, tick: 0 }).join('\n');

test('permission prompt offers one-shot approval for all tools scoped to the current goal', () => {
  const goalPrompt = stripAnsi(renderPermissionBar({ pending: { toolName: 'bash', preview: 'npm test', allowGoal: true }, width: 100 }).join('\n'));
  assert.match(goalPrompt, /\[g\] Goal: allow all/);
  const regularPrompt = stripAnsi(renderPermissionBar({ pending: { toolName: 'bash', preview: 'npm test', allowGoal: false }, width: 100 }).join('\n'));
  assert.doesNotMatch(regularPrompt, /All tools for this goal/);
});

test('command cards are compact by default and reveal command output when expanded', () => {
  const tool = {
    type: 'tool',
    name: 'bash',
    summary: 'npm test',
    command: 'npm test',
    detailText: 'Exit code: 0\nSTDOUT:\nall tests passed',
    status: 'ok',
    expanded: false,
  };
  const collapsed = stripAnsi(renderTool(tool));
  assert.match(collapsed, /click to expand/);
  assert.doesNotMatch(collapsed, /all tests passed/);

  tool.expanded = true;
  const expanded = stripAnsi(renderTool(tool));
  assert.match(expanded, /COMMAND/);
  assert.match(expanded, /npm test/);
  assert.match(expanded, /all tests passed/);
});

test('file cards show red removals and green additions when expanded', () => {
  const diffLines = buildDiffLines('old line\nkeep', 'new line\nkeep');
  const collapsed = stripAnsi(renderTool({
    type: 'tool', name: 'edit_file', path: 'src/example.js', summary: 'src/example.js',
    diffLines, status: 'ok', expanded: false,
  }));
  assert.doesNotMatch(collapsed, /old line/);

  const expanded = stripAnsi(renderTool({
    type: 'tool', name: 'edit_file', path: 'src/example.js', summary: 'src/example.js',
    diffLines, status: 'ok', expanded: true,
  }));
  assert.match(expanded, /-\s+1 │ old line/);
  assert.match(expanded, /\+\s+1 │ new line/);
});

test('new-file diff contains only green additions', () => {
  const diff = stripAnsi(buildDiffLines('', 'first\nsecond').join('\n'));
  assert.match(diff, /\+\s+1 │ first/);
  assert.match(diff, /\+\s+2 │ second/);
  assert.doesNotMatch(diff, /^- /m);
});

test('write_file shows only added lines even when it overwrites an existing file', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fast-code-write-test-'));
  try {
    await fs.writeFile(path.join(directory, 'existing.txt'), 'old content\nthat is replaced', 'utf8');
    const result = await toolWrite({ path: 'existing.txt', content: 'new content\nwritten here' }, directory);
    const diff = stripAnsi(result.diffLines.join('\n'));
    assert.match(diff, /\+\s+1 │ new content/);
    assert.match(diff, /\+\s+2 │ written here/);
    assert.doesNotMatch(diff, /^- /m);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('file diffs do not render a phantom added line for a trailing newline', () => {
  const diff = stripAnsi(buildDiffLines('', 'first\nsecond\n').join('\n'));
  assert.match(diff, /\+\s+1 │ first/);
  assert.match(diff, /\+\s+2 │ second/);
  assert.doesNotMatch(diff, /\+\s+3 │/);
});

test('SGR mouse click parser reports the clicked terminal cell', () => {
  assert.deepEqual(parseKeySequence(Buffer.from('\x1b[<0;42;8M')), [
    { name: 'mouseclick', col: 42, row: 8 },
  ]);
});
