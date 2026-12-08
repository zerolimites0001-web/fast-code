import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWorkPlanAction, formatWorkPlanForPrompt } from '../src/core/work-plan.js';
import { repairInterruptedToolCalls } from '../src/core/agent.js';
import { getActiveToolDefinitions } from '../src/tools/index.js';

test('durable work plans require a goal, tasks, and evidence before completion', () => {
  const created = applyWorkPlanAction(null, {
    action: 'create',
    goal: 'Ship the feature safely',
    tasks: [
      { id: 'impl', title: 'Implement', acceptance: 'Feature exists' },
      { id: 'test', title: 'Verify', acceptance: 'Tests pass' },
    ],
  });
  assert.equal(created.isError, false);
  assert.equal(created.plan.status, 'active');

  const premature = applyWorkPlanAction(created.plan, { action: 'complete' });
  assert.equal(premature.isError, true);
  assert.match(premature.output, /Unfinished tasks/);

  const noEvidence = applyWorkPlanAction(created.plan, { action: 'update_task', task_id: 'impl', task_status: 'completed' });
  assert.equal(noEvidence.isError, true);
  assert.match(noEvidence.output, /verification evidence/);
});

test('work plan checkpoints persist actionable state and can pause/resume', () => {
  let plan = applyWorkPlanAction(null, {
    action: 'create',
    goal: 'Finish a long task',
    tasks: [{ id: 'one', title: 'First task' }],
  }).plan;
  plan = applyWorkPlanAction(plan, {
    action: 'checkpoint',
    checkpoint: { summary: 'Inspected the design', current_task_id: 'one', next_steps: ['Implement', 'Run tests'], tests_run: ['none yet'] },
  }).plan;
  assert.deepEqual(plan.latestCheckpoint.nextSteps, ['Implement', 'Run tests']);
  assert.match(formatWorkPlanForPrompt(plan), /DURABLE WORK PLAN \(active\)/);
  assert.match(formatWorkPlanForPrompt(plan), /Next steps: Implement; Run tests/);

  plan = applyWorkPlanAction(plan, { action: 'pause', reason: 'Need a credential' }).plan;
  assert.equal(plan.status, 'paused');
  plan = applyWorkPlanAction(plan, { action: 'resume' }).plan;
  assert.equal(plan.status, 'active');
  assert.equal(plan.pauseReason, '');
});

test('work plan IDs are unique and completed tasks need evidence before mission completion', () => {
  const duplicate = applyWorkPlanAction(null, {
    action: 'create', goal: 'Bad plan', tasks: [{ id: 'same', title: 'One' }, { id: 'same', title: 'Two' }],
  });
  assert.equal(duplicate.isError, true);
  assert.match(duplicate.output, /unique/);

  let plan = applyWorkPlanAction(null, { action: 'create', goal: 'Goal', tasks: [{ id: 'one', title: 'Task' }] }).plan;
  plan = applyWorkPlanAction(plan, { action: 'update_task', task_id: 'one', task_status: 'completed', evidence: 'node --test passed' }).plan;
  plan = applyWorkPlanAction(plan, { action: 'complete' }).plan;
  assert.equal(plan.status, 'completed');
});

test('work-plan tool is exclusive to the main agent', () => {
  const main = getActiveToolDefinitions().map((tool) => tool.name);
  const subagent = getActiveToolDefinitions({ isSubagent: true }).map((tool) => tool.name);
  assert.ok(main.includes('manage_work'));
  assert.ok(!subagent.includes('manage_work'));
});

test('session recovery synthesizes results for tool calls interrupted between checkpoints', () => {
  const history = [
    { role: 'user', content: 'Continue the mission' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'bash' }, { id: 'b', name: 'write_file' }] },
    { role: 'tool', toolCallId: 'a', toolName: 'bash', content: 'done', isError: false },
  ];
  const repaired = repairInterruptedToolCalls(history);
  assert.equal(repaired.length, 4);
  assert.equal(repaired[3].toolCallId, 'b');
  assert.equal(repaired[3].isError, true);
  assert.match(repaired[3].content, /side effect may have occurred/);
});
