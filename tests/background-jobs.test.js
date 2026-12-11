import test from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundJobManager } from '../src/tools/jobs.js';
import { getActiveToolDefinitions } from '../src/tools/index.js';

test('background command jobs start, retain output, and can be waited on', async () => {
  const manager = new BackgroundJobManager();
  const started = manager.start({ command: 'printf background-ok', cwd: process.cwd() });
  assert.match(started.output, new RegExp(started.jobId));
  const result = await manager.wait(started.jobId, 5000);
  assert.equal(result.isError, false);
  assert.match(result.output, /background-ok/);
  assert.equal(result.job.status, 'completed');
});

test('background shell commands default to the process working directory', async () => {
  const manager = new BackgroundJobManager();
  const started = manager.start({ command: 'pwd' });
  const result = await manager.wait(started.jobId, 5000);
  assert.equal(result.isError, false);
  assert.ok(result.output.includes(process.cwd()));
});

test('background jobs are visible to the main agent but isolated between subagents', async () => {
  const manager = new BackgroundJobManager();
  const started = manager.start({ command: 'printf private', cwd: process.cwd(), owner: 'agent-a' });
  assert.equal(manager.status(started.jobId, 'agent-b'), null);
  assert.equal(manager.stop(started.jobId, 'agent-b').isError, true);
  assert.equal(manager.status(started.jobId, 'main').owner, 'agent-a');
  await manager.wait(started.jobId, 5000, 'agent-a');
});

test('subagent orchestration and background job tools are available in intended contexts', () => {
  const mainTools = getActiveToolDefinitions().map((tool) => tool.name);
  const subagentTools = getActiveToolDefinitions({ isSubagent: true }).map((tool) => tool.name);
  for (const name of ['spawn_agents', 'wait_agents', 'configure_subagents', 'wait_command', 'command_status', 'stop_command']) {
    assert.ok(mainTools.includes(name), `${name} should be available to the main agent`);
  }
  assert.ok(subagentTools.includes('notify_parent'));
  assert.ok(subagentTools.includes('wait_command'));
  assert.ok(!subagentTools.includes('spawn_agents'));
  assert.ok(!mainTools.includes('notify_parent'));
});
