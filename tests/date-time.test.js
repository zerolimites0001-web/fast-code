import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDateTimeContext } from '../src/utils/date-time.js';
import { buildSystemPrompt } from '../src/core/memory.js';
import { buildSystemPrompt as buildLegacySystemPrompt } from '../src/agent/memory.js';

const fixedDate = new Date('2026-12-07T15:04:05.000Z');

test('date-time context includes a local wall clock, named timezone, offset, and UTC instant', () => {
  assert.equal(
    formatDateTimeContext(fixedDate, 'America/Fortaleza'),
    'Monday, 2026-12-07 12:04:05 America/Fortaleza (UTC-03:00); UTC 2026-12-07T15:04:05.000Z',
  );
});

test('main agent prompt includes the injected live date and time and freshness guidance', () => {
  const prompt = buildSystemPrompt({
    cwd: '/workspace', model: 'test-model', provider: { label: 'Test Provider' },
    now: fixedDate, timeZone: 'America/Fortaleza',
  });
  assert.match(prompt, /Current date and time \(live system clock\): Monday, 2026-12-07 12:04:05 America\/Fortaleza \(UTC-03:00\); UTC 2026-12-07T15:04:05\.000Z/);
  assert.match(prompt, /if exact current time matters later, check the OS clock again/);
  assert.match(prompt, /Current project working directory \(absolute path\): \/workspace/);
  assert.match(prompt, /search\/review the current project and global memory already included/);
  assert.match(prompt, /do not call read_image\/read_gif on the same files again/);
});

test('legacy agent prompt also receives the current date and time', () => {
  const prompt = buildLegacySystemPrompt({
    cwd: '/workspace', model: 'test-model', provider: { label: 'Test Provider' }, memoryFiles: [],
    now: fixedDate, timeZone: 'America/Fortaleza',
  });
  assert.match(prompt, /2026-12-07 12:04:05 America\/Fortaleza/);
});
