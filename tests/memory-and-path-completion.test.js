import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { managePermanentMemory, resolveMemoryFile } from '../src/core/memory-store.js';
import { loadProjectMemory, loadSystemMd } from '../src/core/memory.js';
import { findPathCompletions } from '../src/tui/path-completion.js';
import { getActiveToolDefinitions } from '../src/tools/index.js';

async function temporaryProject(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fast-code-memory-'));
  await fs.mkdir(path.join(root, '.git'));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('permanent memory creates a structured template and supports topic-scoped incremental edits', async () => {
  await temporaryProject(async (root) => {
    const memoryPath = await resolveMemoryFile(root);
    assert.equal(memoryPath, path.join(root, '.fast-code', 'MEMORY.md'));
    await managePermanentMemory(root, { action: 'read' });
    const initial = await fs.readFile(memoryPath, 'utf8');
    assert.match(initial, /^# Permanent Memory/m);
    assert.match(initial, /^## Architecture$/m);

    let result = await managePermanentMemory(root, { action: 'add', topic: 'architecture', entry: 'Provider adapters serialize multimodal user messages.' });
    assert.equal(result.isError, false);
    assert.match(await fs.readFile(memoryPath, 'utf8'), /Provider adapters serialize multimodal user messages/);

    result = await managePermanentMemory(root, { action: 'replace', topic: 'architecture', old_entry: 'Provider adapters serialize multimodal user messages.', entry: 'Provider adapters support user image attachments.' });
    assert.equal(result.isError, false);
    assert.doesNotMatch(await fs.readFile(memoryPath, 'utf8'), /serialize multimodal/);

    result = await managePermanentMemory(root, { action: 'remove', topic: 'architecture', old_entry: 'Provider adapters support user image attachments.' });
    assert.equal(result.isError, false);
    assert.match(await fs.readFile(memoryPath, 'utf8'), /## Architecture\n- \(add verified, reusable facts here\)/);
  });
});

test('legacy root MEMORY.md remains editable when present', async () => {
  await temporaryProject(async (root) => {
    const legacyPath = path.join(root, 'MEMORY.md');
    await fs.writeFile(legacyPath, '# Permanent Memory\n\n## Commands and Workflows\n- Existing note.\n');
    assert.equal(await resolveMemoryFile(root), legacyPath);
    const result = await managePermanentMemory(root, { action: 'add', topic: 'commands', entry: 'New note.' });
    assert.equal(result.isError, false);
    assert.match(await fs.readFile(legacyPath, 'utf8'), /New note/);
  });
});

test('hidden project memory files are loaded and hidden SYSTEM.md takes precedence', async () => {
  await temporaryProject(async (root) => {
    const hiddenDir = path.join(root, '.fast-code');
    await fs.mkdir(hiddenDir);
    await fs.writeFile(path.join(hiddenDir, 'MEMORY.md'), '# Durable memory\n- Keep user preferences in memory.\n');
    await fs.writeFile(path.join(hiddenDir, 'AGENTS.md'), 'Use project-specific instructions.\n');
    await fs.writeFile(path.join(root, 'SYSTEM.md'), 'legacy system prompt');
    await fs.writeFile(path.join(hiddenDir, 'SYSTEM.md'), 'hidden system prompt');

    const files = await loadProjectMemory(root);
    assert.ok(files.some((file) => file.path === path.join(hiddenDir, 'MEMORY.md')));
    assert.ok(files.some((file) => file.path === path.join(hiddenDir, 'AGENTS.md')));
    const system = await loadSystemMd(root);
    assert.equal(system.path, path.join(hiddenDir, 'SYSTEM.md'));
    assert.match(system.content, /hidden system prompt/);
  });
});

test('permanent memory refuses likely credentials and duplicate notes', async () => {
  await temporaryProject(async (root) => {
    let result = await managePermanentMemory(root, { action: 'add', topic: 'commands', entry: 'API_KEY=sk-abcdef0123456789abcdef' });
    assert.equal(result.isError, true);
    assert.match(result.output, /Refusing to store/);

    result = await managePermanentMemory(root, { action: 'add', topic: 'commands', entry: 'Use npm test for verification.' });
    assert.equal(result.isError, false);
    result = await managePermanentMemory(root, { action: 'add', topic: 'commands', entry: 'Use npm test for verification.' });
    assert.equal(result.isError, false);
    assert.match(result.output, /already present/);
  });
});

test('permanent memory tool is available only to the main build agent', () => {
  const main = getActiveToolDefinitions().map((tool) => tool.name);
  const subagent = getActiveToolDefinitions({ isSubagent: true }).map((tool) => tool.name);
  assert.ok(main.includes('manage_memory'));
  assert.ok(!subagent.includes('manage_memory'));
});

test('Tab path completion finds matching directories with a trailing slash', async () => {
  await temporaryProject(async (root) => {
    await fs.mkdir(path.join(root, 'folder-name'));
    await fs.mkdir(path.join(root, 'folder-other'));
    const result = await findPathCompletions('./folder-n', 10, root);
    assert.deepEqual(result.matches.map((match) => match.value), ['./folder-name/']);
    assert.equal(result.matches[0].isDirectory, true);
  });
});

test('Tab completion inside /attach accepts image paths and handles quoted filenames', async () => {
  await temporaryProject(async (root) => {
    await fs.writeFile(path.join(root, 'my picture.png'), 'image');
    const text = '/attach "my pic';
    const result = await findPathCompletions(text, text.length, root);
    assert.equal(result.quoteChar, '"');
    assert.equal(result.matches[0].value, 'my picture.png');
  });
});
