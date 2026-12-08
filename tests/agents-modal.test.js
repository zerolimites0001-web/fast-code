import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentsModal } from '../src/tui/agents-modal.js';

test('subagent session view lets the user interrupt one live subagent', async () => {
  const controller = new AbortController();
  const app = {
    state: {
      subagents: [{ role: 'Test runner', status: 'running', statusText: 'Running tests', prompt: 'Run tests', events: [], controller }],
    },
    scheduleRender() {},
  };
  const modal = new AgentsModal(app);
  await modal.handleKey({ name: 'x' });
  assert.equal(controller.signal.aborted, true);
});
