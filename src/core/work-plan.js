const TASK_STATUSES = new Set(['queued', 'in_progress', 'completed', 'blocked']);
const MAX_PLAN_TASKS = 40;
const MAX_CHECKPOINTS = 30;
const NON_VERIFICATION_RE = /^(?:none|n\/?a|not run|not tested|no tests?|skip(?:ped)?|unable|could not|couldn't|não|nao|sem teste)\b/i;
const VERIFICATION_ACTION_RE = /\b(?:run|ran|test(?:ed|ing)?|play(?:ed|test)?|launch(?:ed)?|start(?:ed)?|execut(?:e|ed)|smoke|observ(?:e|ed)|verif(?:y|ied)|check(?:ed)?|exercis(?:e|ed)|rodou|executou|testou|jogou|iniciou|abriu|verificou|validou)\b/i;
const SUCCESS_RESULT_RE = /\b(?:pass(?:ed)?|green|success(?:ful)?|loaded|rendered|worked|works|working|behaved|expected|confirmed|verified|updated|completed|passed|funciona|funcionou|passou|aprovado|carregou|abriu|correto|esperado|renderizou|jogável|jogavel)\b/i;
const FAILURE_RESULT_RE = /\b(?:fail(?:ed|s)?|error|broken|crash(?:ed)?|not working|doesn't work|não funciona|nao funciona|falhou|erro|quebrou)\b/i;
const OBSERVED_RESULT_RE = /\b(?:output|shows?|contains?|listed|confirmed|observed|matches|exists|created|moved|renamed|copied|deleted|organized|sorted|saved|updated|reviewed|found|present|appears?|verified|conferido|mostra|contém|listado|confirmado|organizado|movido|criado|salvo|atualizado|encontrado|presente)\b/i;
const PRODUCT_SCOPE_RE = /\b(?:game|app|application|website|web\s*app|web\s*site|software|feature|bug|codebase|code|api|service|server|cli|ui|user interface|script|program|package|library)\b/i;
const IMPLEMENTATION_INTENT_RE = /\b(?:make|build|create|develop|implement|write|code|fix|debug|refactor|ship|deploy|add|modify|change|improve|enhance|polish|maintain|works?)\b/i;
const EXPLICIT_RUNTIME_CHECK_RE = /\b(?:(?:run|execute|pass|failing)\b.{0,24}\b(?:tests?|test suite|unit tests?|integration tests?|e2e tests?)|test\b.{0,20}\b(?:app|game|website|site|software|feature|code|api)|playtest|smoke test|compile|build and run|launch (?:the )?(?:app|game|website|site))\b/i;

export function requiresRunVerification(plan) {
  if (!plan) return false;
  const goal = cleanText(plan.goal, 2000);
  const tasks = plan.tasks || [];
  const scope = [goal, ...tasks.flatMap((task) => [task.title, task.acceptance])].filter(Boolean).join(' ');
  const goalIsProductChange = PRODUCT_SCOPE_RE.test(goal) && IMPLEMENTATION_INTENT_RE.test(goal);
  const hasImplementationTask = tasks.some((task) => PRODUCT_SCOPE_RE.test(cleanText(task.title, 240))
    && /\b(?:build|develop|implement|code|fix|debug|refactor|modify|change|add|improve|enhance|polish|maintain)\b/i.test(cleanText(task.title, 240)));
  return EXPLICIT_RUNTIME_CHECK_RE.test(scope) || goalIsProductChange || hasImplementationTask;
}

function isSuccessfulVerification(value) {
  const evidence = cleanText(value, 500);
  return evidence.length >= 16
    && !NON_VERIFICATION_RE.test(evidence)
    && !FAILURE_RESULT_RE.test(evidence)
    && VERIFICATION_ACTION_RE.test(evidence)
    && SUCCESS_RESULT_RE.test(evidence);
}

function hasVerificationEvidence(plan) {
  return plan.latestCheckpoint?.testsRun?.some(isSuccessfulVerification) || false;
}

function isObservedTaskResult(value) {
  const evidence = cleanText(value, 500);
  return evidence.length >= 12
    && !NON_VERIFICATION_RE.test(evidence)
    && !FAILURE_RESULT_RE.test(evidence)
    && OBSERVED_RESULT_RE.test(evidence);
}

function cleanText(value, limit = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function normalizeList(value, limit = 40) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => cleanText(String(item ?? ''), 500)).filter(Boolean).slice(0, limit);
}

export function applyWorkPlanAction(currentPlan, args = {}) {
  const action = args.action;
  const now = Date.now();
  let plan = currentPlan ? structuredClone(currentPlan) : null;

  if (action === 'create') {
    if (plan && ['active', 'paused', 'blocked'].includes(plan.status)) {
      return { plan, isError: true, output: `A work plan is already ${plan.status}. Resume it, pause it, or complete/cancel it before creating another.` };
    }
    const goal = cleanText(args.goal, 2000);
    const tasks = Array.isArray(args.tasks) ? args.tasks.slice(0, MAX_PLAN_TASKS) : [];
    if (!goal || !tasks.length) return { plan, isError: true, output: 'Creating a work plan requires a goal and at least one task.' };
    const missingAcceptance = tasks.map((task, index) => cleanText(task?.acceptance, 1000) ? null : cleanText(task?.id, 80) || `task-${index + 1}`).filter(Boolean);
    if (missingAcceptance.length) return { plan, isError: true, output: `Every work-plan task needs a concrete acceptance criterion. Add acceptance for: ${missingAcceptance.join(', ')}.` };
    plan = {
      id: `mission-${now.toString(36)}`,
      goal,
      status: 'active',
      createdAt: now,
      updatedAt: now,
      tasks: tasks.map((task, index) => ({
        id: cleanText(task?.id, 80) || `task-${String(index + 1).padStart(2, '0')}`,
        title: cleanText(task?.title, 240) || `Task ${index + 1}`,
        acceptance: cleanText(task?.acceptance, 1000),
        status: 'queued',
        evidence: '',
        notes: '',
      })),
      checkpoints: [],
      latestCheckpoint: null,
      pauseReason: '',
    };
    const duplicateIds = plan.tasks.map((task) => task.id).filter((id, index, all) => all.indexOf(id) !== index);
    if (duplicateIds.length) return { plan: currentPlan || null, isError: true, output: `Task IDs must be unique: ${[...new Set(duplicateIds)].join(', ')}` };
    return { plan, isError: false, output: `Started durable work plan ${plan.id}: ${goal}\n${plan.tasks.map((task) => `- ${task.id}: ${task.title}`).join('\n')}` };
  }

  if (!plan) return { plan: null, isError: action !== 'status', output: 'There is no work plan in this session yet. Use action=create with a goal and task list.' };

  if (action === 'status') {
    return { plan, isError: false, output: JSON.stringify(plan, null, 2) };
  }
  if (action === 'update_task') {
    const task = plan.tasks.find((item) => item.id === args.task_id);
    if (!task) return { plan, isError: true, output: `Unknown task ID: ${args.task_id || '(missing)'}` };
    if (!TASK_STATUSES.has(args.task_status)) return { plan, isError: true, output: `Invalid task status: ${args.task_status || '(missing)'}` };
    const evidence = cleanText(args.evidence, 2000);
    if (args.task_status === 'completed' && !evidence) return { plan, isError: true, output: 'A task can only be marked completed with concise evidence showing its acceptance criteria were met.' };
    if (args.task_status === 'completed') {
      const validEvidence = requiresRunVerification(plan) ? isSuccessfulVerification(evidence) : isObservedTaskResult(evidence);
      if (!validEvidence) {
        return {
          plan,
          isError: true,
          output: requiresRunVerification(plan)
            ? 'This software/product task needs concrete run/test/playtest evidence and its observed result.'
            : 'Describe an observable result that satisfies the task (for example, what the resulting folder contains or what file was moved).',
        };
      }
    }
    task.status = args.task_status;
    if (args.note !== undefined) task.notes = cleanText(args.note, 2000);
    if (args.acceptance !== undefined) task.acceptance = cleanText(args.acceptance, 1000);
    if (evidence) task.evidence = evidence;
    task.updatedAt = now;
    plan.updatedAt = now;
    return { plan, isError: false, output: `Updated ${task.id} (${task.title}) → ${task.status}${task.evidence ? `; evidence: ${task.evidence}` : ''}` };
  }
  if (action === 'checkpoint') {
    const input = args.checkpoint || {};
    const summary = cleanText(input.summary, 4000);
    if (!summary) return { plan, isError: true, output: 'A checkpoint requires a concise summary of work completed and current state.' };
    const checkpoint = {
      at: now,
      summary,
      currentTaskId: cleanText(input.current_task_id, 80),
      filesChanged: normalizeList(input.files_changed),
      decisions: normalizeList(input.decisions),
      testsRun: normalizeList(input.tests_run),
      nextSteps: normalizeList(input.next_steps),
      blockers: normalizeList(input.blockers),
    };
    plan.checkpoints.push(checkpoint);
    if (plan.checkpoints.length > MAX_CHECKPOINTS) plan.checkpoints.splice(0, plan.checkpoints.length - MAX_CHECKPOINTS);
    plan.latestCheckpoint = checkpoint;
    plan.updatedAt = now;
    return { plan, isError: false, output: `Checkpoint saved (${new Date(now).toISOString()}). Next: ${checkpoint.nextSteps.join('; ') || 'continue the active work plan.'}` };
  }
  if (action === 'pause') {
    plan.status = 'paused';
    plan.pauseReason = cleanText(args.reason, 1000) || 'Paused by the agent.';
    plan.updatedAt = now;
    return { plan, isError: false, output: `Work plan paused: ${plan.pauseReason}` };
  }
  if (action === 'resume') {
    if (plan.status === 'completed' || plan.status === 'cancelled') return { plan, isError: true, output: `Cannot resume a ${plan.status} work plan.` };
    plan.status = 'active';
    plan.pauseReason = '';
    plan.updatedAt = now;
    return { plan, isError: false, output: `Resumed work plan ${plan.id}. Continue from the latest checkpoint and unfinished tasks.` };
  }
  if (action === 'complete') {
    const unfinished = plan.tasks.filter((task) => task.status !== 'completed');
    if (unfinished.length) return { plan, isError: true, output: `Cannot complete the work plan yet. Unfinished tasks: ${unfinished.map((task) => `${task.id} (${task.status})`).join(', ')}` };
    const needsRunVerification = requiresRunVerification(plan);
    if (needsRunVerification && !hasVerificationEvidence(plan)) {
      return { plan, isError: true, output: 'Cannot complete this software/product plan without a checkpoint recording a relevant test, build, launch, or playtest and its observed result. Save the concrete command or interaction and outcome in checkpoint.tests_run.' };
    }
    if (!needsRunVerification && !plan.latestCheckpoint?.summary) {
      return { plan, isError: true, output: 'Cannot complete yet: save a checkpoint summarizing the actual work and observed result. Do not run unrelated tests for organizational or administrative tasks.' };
    }
    const missingAcceptance = plan.tasks.filter((task) => !String(task.acceptance || '').trim());
    if (missingAcceptance.length) return { plan, isError: true, output: `Cannot complete yet: add concrete acceptance criteria for ${missingAcceptance.map((task) => task.id).join(', ')}.` };
    const weakEvidence = plan.tasks.filter((task) => !(needsRunVerification
      ? isSuccessfulVerification(task.evidence)
      : isObservedTaskResult(task.evidence)));
    if (weakEvidence.length) {
      return {
        plan,
        isError: true,
        output: needsRunVerification
          ? `Cannot complete yet: add concrete test/run/playtest evidence for ${weakEvidence.map((task) => task.id).join(', ')}.`
          : `Cannot complete yet: describe the actual observable result for ${weakEvidence.map((task) => task.id).join(', ')}.`,
      };
    }
    plan.status = 'completed';
    plan.completedAt = now;
    plan.pauseReason = '';
    plan.updatedAt = now;
    return { plan, isError: false, output: `Work plan ${plan.id} marked completed. All ${plan.tasks.length} tasks have ${needsRunVerification ? 'test/run verification' : 'observed result'} evidence.` };
  }
  if (action === 'cancel') {
    plan.status = 'cancelled';
    plan.pauseReason = cleanText(args.reason, 1000) || 'Cancelled by the agent.';
    plan.updatedAt = now;
    return { plan, isError: false, output: `Work plan cancelled: ${plan.pauseReason}` };
  }

  return { plan, isError: true, output: `Unknown work-plan action: ${action || '(missing)'}` };
}

export function shouldAutoApproveWorkPlanTools(state) {
  return (state.workPlan?.status === 'active' && state.workPlan.allowAllTools === true)
    || state.goalAutoApprovePending === 'enabled';
}

export function getWorkPlanAgentMode(state) {
  return state.workPlan?.status === 'active' || Boolean(state.goalAutoApprovePending) ? 'build' : state.agentMode;
}

export function formatWorkPlanForPrompt(plan) {
  if (!plan) return '';
  const completed = plan.tasks.filter((task) => task.status === 'completed').length;
  const runVerification = requiresRunVerification(plan);
  const evidencePolicy = runVerification
    ? 'Evidence required: actual successful relevant test/build/launch/playtest plus observed task outcomes.'
    : 'Evidence required: observed task outcomes; do not add unrelated tests, browser checks, or playtests.';
  const taskLines = plan.tasks.map((task) => `- ${task.id} [${task.status}] ${task.title}${task.acceptance ? ` — Done when: ${task.acceptance}` : ''}${task.evidence ? ` — Evidence: ${task.evidence}` : ''}${task.notes ? ` — Notes: ${task.notes}` : ''}`).join('\n');
  const checkpoint = plan.latestCheckpoint
    ? `\nLatest checkpoint: ${plan.latestCheckpoint.summary}\nNext steps: ${plan.latestCheckpoint.nextSteps.join('; ') || 'none recorded'}\nFiles changed: ${plan.latestCheckpoint.filesChanged.join(', ') || 'none recorded'}${plan.latestCheckpoint.testsRun.length ? `\nTests run: ${plan.latestCheckpoint.testsRun.join('; ')}` : ''}\nBlockers: ${plan.latestCheckpoint.blockers.join('; ') || 'none'}`
    : '\nNo checkpoint saved yet.';
  return `DURABLE WORK PLAN (${plan.status}) — ${completed}/${plan.tasks.length} tasks complete\n${evidencePolicy}${plan.allowAllTools ? '\nTool approvals: all tools explicitly authorized for this goal only.' : ''}\nGoal: ${plan.goal}\n${taskLines}${checkpoint}${plan.pauseReason ? `\nPause reason: ${plan.pauseReason}` : ''}`;
}
