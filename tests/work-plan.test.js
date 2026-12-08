import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWorkPlanAction, formatWorkPlanForPrompt, getWorkPlanAgentMode, shouldAutoApproveWorkPlanTools } from '../src/core/work-plan.js';
import { hasSuccessfulVerificationExecution, repairInterruptedToolCalls } from '../src/core/agent.js';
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
    tasks: [{ id: 'one', title: 'First task', acceptance: 'Feature implemented and verified' }],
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
    action: 'create', goal: 'Bad plan', tasks: [{ id: 'same', title: 'One', acceptance: 'first is verified' }, { id: 'same', title: 'Two', acceptance: 'second is verified' }],
  });
  assert.equal(duplicate.isError, true);
  assert.match(duplicate.output, /unique/);

  let plan = applyWorkPlanAction(null, { action: 'create', goal: 'Goal', tasks: [{ id: 'one', title: 'Task', acceptance: 'The feature works correctly' }] }).plan;
  plan = applyWorkPlanAction(plan, { action: 'update_task', task_id: 'one', task_status: 'completed', evidence: 'node --test passed with all tests green' }).plan;
  const noRunEvidence = applyWorkPlanAction(plan, { action: 'complete' });
  assert.equal(noRunEvidence.isError, true);
  assert.match(noRunEvidence.output, /checkpoint recording/);
  plan = applyWorkPlanAction(plan, { action: 'checkpoint', checkpoint: { summary: 'Ran the requested verification.', tests_run: ['node --test: 60 tests passed'] } }).plan;
  plan = applyWorkPlanAction(plan, { action: 'complete' }).plan;
  assert.equal(plan.status, 'completed');
});

test('work-plan execution requires concrete acceptance criteria and observed run/playtest evidence', () => {
  const incomplete = applyWorkPlanAction(null, { action: 'create', goal: 'Make a game', tasks: [{ title: 'Create a game' }] });
  assert.equal(incomplete.isError, true);
  assert.match(incomplete.output, /acceptance criterion/);

  let plan = applyWorkPlanAction(null, { action: 'create', goal: 'Make a game', tasks: [{ id: 'playtest', title: 'Polish and test the game', acceptance: 'The game launches, controls work, and the main loop is playable.' }] }).plan;
  plan = applyWorkPlanAction(plan, { action: 'update_task', task_id: 'playtest', task_status: 'completed', evidence: 'Launched the game and played through a complete round; movement and scoring behaved as expected.' }).plan;
  plan = applyWorkPlanAction(plan, { action: 'checkpoint', checkpoint: { summary: 'Completed initial implementation.', tests_run: ['No tests run yet'] } }).plan;
  const premature = applyWorkPlanAction(plan, { action: 'complete' });
  assert.equal(premature.isError, true);
  assert.match(premature.output, /actual verification run/);

  plan = applyWorkPlanAction(plan, { action: 'checkpoint', checkpoint: { summary: 'Launched and manually played the main loop.', tests_run: ['Manual playtest: launched the game, used movement controls, completed a round, and confirmed score updates.'] } }).plan;
  assert.equal(applyWorkPlanAction(plan, { action: 'complete' }).isError, false);
});

test('goal completion can verify actual successful tool executions instead of trusting written claims', () => {
  assert.equal(hasSuccessfulVerificationExecution([]), false);
  const toolRun = [
    { role: 'assistant', toolCalls: [{ id: 'test-1', name: 'bash', args: { command: 'npm test' } }] },
    { role: 'tool', toolCallId: 'test-1', toolName: 'bash', content: 'Exit code: 0\\n61 tests passed', isError: false },
  ];
  assert.equal(hasSuccessfulVerificationExecution(toolRun), true);

  const notVerification = [
    { role: 'assistant', toolCalls: [{ id: 'echo-1', name: 'bash', args: { command: 'echo created' } }] },
    { role: 'tool', toolCallId: 'echo-1', toolName: 'bash', content: 'Exit code: 0\\ncreated', isError: false },
  ];
  assert.equal(hasSuccessfulVerificationExecution(notVerification), false);

  const failedRun = toolRun.map((message) => message.role === 'tool' ? { ...message, isError: true, content: 'Exit code: 1' } : message);
  assert.equal(hasSuccessfulVerificationExecution(failedRun), false);
});

test('goal allow-all permission stays scoped to the work plan and promotes it to build mode', () => {
  assert.equal(shouldAutoApproveWorkPlanTools({ config: { permissionMode: 'strict' }, agentMode: 'plan' }), false);
  assert.equal(getWorkPlanAgentMode({ agentMode: 'plan', goalAutoApprovePending: 'offer' }), 'build');
  assert.equal(shouldAutoApproveWorkPlanTools({ goalAutoApprovePending: 'enabled' }), true);
  assert.equal(shouldAutoApproveWorkPlanTools({ workPlan: { status: 'active', allowAllTools: true } }), true);
  assert.equal(shouldAutoApproveWorkPlanTools({ workPlan: { status: 'active' } }), false);
  assert.equal(getWorkPlanAgentMode({ agentMode: 'plan', workPlan: { status: 'active' } }), 'build');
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
