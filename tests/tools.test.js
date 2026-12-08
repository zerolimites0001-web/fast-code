import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { toolBash } from '../src/tools/bash.js';
import { authorizeTool } from '../src/tools/index.js';

test('bash defaults to the user home directory, not the project directory', async () => {
  const result = await toolBash({ command: 'pwd' }, process.cwd());
  assert.equal(result.isError, false);
  assert.ok(result.output.includes(os.homedir()));
});

test('Esc abort kills an active shell command promptly', async () => {
  const controller = new AbortController();
  const command = toolBash({ command: 'node -e "setTimeout(() => {}, 30000)"' }, process.cwd(), { signal: controller.signal });
  setTimeout(() => controller.abort(), 80);
  const startedAt = Date.now();
  const result = await command;
  assert.ok(Date.now() - startedAt < 3000, 'the command should stop promptly');
  assert.match(result.output, /Command aborted/);
  assert.equal(result.isError, true);
});

test('bash can explicitly use a path relative to the project', async () => {
  const projectDir = process.cwd();
  const result = await toolBash({ command: 'pwd', cwd: '.' }, projectDir);
  assert.equal(result.isError, false);
  assert.ok(result.output.includes(projectDir));
});

test('protected tools fail closed without explicit approval', async () => {
  const sessionAllowed = new Set();
  assert.equal(await authorizeTool({ name: 'bash' }, 'ask', sessionAllowed), false);
  assert.equal(await authorizeTool({ name: 'bash' }, 'ask', sessionAllowed, async () => 'no'), false);
  assert.equal(await authorizeTool({ name: 'bash' }, 'ask', sessionAllowed, async () => 'yes'), true);
  assert.equal(await authorizeTool({ name: 'bash' }, 'ask', sessionAllowed, async () => 'always'), true);
  assert.equal(sessionAllowed.has('bash'), true);
});

test('read-only tools do not require permission in ask mode', async () => {
  assert.equal(await authorizeTool({ name: 'read_file' }, 'ask', new Set()), true);
});
