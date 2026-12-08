import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTranscript } from '../src/tui/components.js';
import { stripAnsi } from '../src/utils/format.js';

test('TUI presents provider errors in a titled card with an actionable hint', () => {
  const lines = renderTranscript({
    items: [{ type: 'notice', level: 'error', text: 'Provider HTTP 429: {"error":{"message":"Rate limit exceeded"}}' }],
    width: 82,
    showThinking: false,
    busyState: null,
    tick: 0,
  }).map(stripAnsi).join('\n');
  assert.match(lines, /Request limit reached/);
  assert.match(lines, /Rate limit exceeded/);
  assert.doesNotMatch(lines, /\{"error"/);
  assert.match(lines, /Wait a moment, then retry/);
});

test('queued messages are visually distinct in the transcript', () => {
  const lines = renderTranscript({
    items: [{ type: 'user', text: 'Please also check the tests', queued: true }],
    width: 82,
    showThinking: false,
    busyState: null,
    tick: 0,
  }).map(stripAnsi).join('\n');
  assert.match(lines, /QUEUED/);
  assert.match(lines, /Please also check the tests/);
});
