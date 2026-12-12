import { estimateCost } from '../providers/metadata.js';
import { streamChat } from '../providers/index.js';
import { listAllProviders, resolveApiKey, resolveProvider } from '../providers/registry.js';
import { getModelMetadata } from '../providers/metadata.js';
import { BackgroundJobManager } from '../tools/jobs.js';
import { applyWorkPlanAction, formatWorkPlanForPrompt, getWorkPlanAgentMode, requiresRunVerification, shouldAutoApproveWorkPlanTools } from './work-plan.js';
import { managePermanentMemory } from './memory-store.js';
import { createSessionRecord, saveSession } from '../storage/sessions.js';
import { authorizeTool, executeTool, getActiveToolDefinitions, isToolAllowedInMode } from '../tools/index.js';
import { formatTokens } from '../utils/format.js';
import { formatDateTimeContext } from '../utils/date-time.js';
import { buildSystemPrompt, refreshProjectContext } from './memory.js';
import { getActiveThinking } from '../providers/thinking.js';

const MAX_LONG_RUN_MS = 12 * 60 * 60 * 1000;
const AUTO_COMPACT_RATIO = 0.72;

export function formatAttachedImageContext(userText, attachments = []) {
  if (!attachments.length) return String(userText || '');
  const names = attachments.map((attachment, index) => attachment?.name || `image ${index + 1}`);
  return `${userText}\n\n[Attached images already included visually with this message: ${names.join(', ')}. Inspect these existing attachments directly; do not reread the same files with read_image/read_gif.]`;
}

export function repairInterruptedToolCalls(messages = []) {
  for (let index = 0; index < messages.length; index++) {
    const assistant = messages[index];
    if (assistant.role !== 'assistant' || !assistant.toolCalls?.length) continue;
    let next = index + 1;
    const completedIds = new Set();
    while (next < messages.length && messages[next].role === 'tool') {
      if (messages[next].toolCallId) completedIds.add(messages[next].toolCallId);
      next++;
    }
    const interrupted = assistant.toolCalls.filter((toolCall) => !completedIds.has(toolCall.id));
    if (!interrupted.length) continue;
    messages.splice(next, 0, ...interrupted.map((toolCall) => ({
      role: 'tool',
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      content: 'This tool call was interrupted before its result was saved. A side effect may have occurred; inspect the current workspace/job status before retrying it.',
      isError: true,
    })));
    index = next + interrupted.length - 1;
  }
  return messages;
}

export function hasSuccessfulVerificationExecution(messages = []) {
  const calls = new Map();
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls || []) calls.set(call.id, call);
      continue;
    }
    if (message.role !== 'tool' || message.isError) continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    if (/browser|playwright|puppeteer|cypress/i.test(call.name)) return true;

    if (call.name === 'bash') {
      const command = String(call.args?.command || '');
      const verificationCommand = /(?:^|&&|\|\||;)\s*(?:npm\s+(?:test|run\s+(?:test|build|start|dev|preview|lint|check))|pnpm\s+(?:test|run\s+(?:test|build|start|dev|preview|lint|check))|yarn\s+(?:test|(?:run\s+)?(?:build|start|dev|lint|check))|bun\s+(?:test|run\s+(?:test|build|start|dev|preview|lint|check))|npx\s+(?:playwright|vite|webpack|eslint|tsc)\b|(?:node|python3?|pytest|cargo|go)\s+|curl\s+|wget\s+)/i.test(command);
      if (verificationCommand && /^Exit code:\s*0\b/m.test(String(message.content || ''))) return true;
    }

    if (call.name === 'wait_command' && /\bcompleted\s+\(exit\s+0\)/i.test(String(message.content || ''))) {
      const jobId = String(call.args?.job_id || '');
      const startCall = [...calls.values()].find((candidate) => candidate.name === 'bash'
        && String(candidate.args?.command || '').match(/(?:^|&&|\|\||;)\s*(?:npm|pnpm|yarn|bun|npx|node|python3?|pytest|cargo|go|curl|wget)\b/i)
        && String(messages.find((item) => item.role === 'tool' && item.toolCallId === candidate.id)?.content || '').includes(jobId));
      if (startCall) return true;
    }
  }
  return false;
}

export function hasSuccessfulWorkspaceAction(messages = []) {
  const calls = new Map();
  const directWorkspaceTools = /^(?:read_file|read|write_file|write|edit_file|edit|ls|glob|grep|read_image|read_gif)$/;
  const filesystemCommand = /\b(?:mkdir|mv|cp|install|touch|rm|rmdir|ln|find|ls|tree|stat|git\s+(?:mv|status|diff)|cat|head|tail|grep)\b/i;
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.toolCalls || []) calls.set(call.id, call);
      continue;
    }
    if (message.role !== 'tool' || message.isError) continue;
    const call = calls.get(message.toolCallId);
    if (!call) continue;
    if (directWorkspaceTools.test(call.name) && String(message.content || '').trim()) return true;
    if (call.name === 'bash'
      && filesystemCommand.test(String(call.args?.command || ''))
      && /^Exit code:\s*0\b/m.test(String(message.content || ''))) return true;
    if (call.name.startsWith('mcp__') && String(message.content || '').trim()) return true;
  }
  return false;
}

function authorizeWithQueue(state, tc, hooks, summary) {
  const run = async () => {
    if (shouldAutoApproveWorkPlanTools(state)) return true;
    const askPermission = async (...args) => {
      const decision = await hooks.askPermission?.(...args);
      if (decision !== 'goal') return decision;
      if (state.workPlan?.status === 'active') state.workPlan.allowAllTools = true;
      else if (state.goalAutoApprovePending) state.goalAutoApprovePending = 'enabled';
      await persistAgentState(state).catch(() => {});
      return 'yes';
    };
    return authorizeTool(tc, state.config.permissionMode, state.sessionAllowed, askPermission, summary);
  };
  const result = (state.permissionQueue || Promise.resolve()).then(run, run);
  state.permissionQueue = result.then(() => undefined, () => undefined);
  return result;
}

export function estimateMessagesTokens(messages) {
  let chars = 0;
  for (const m of messages || []) {
    if (m.content) chars += String(m.content).length;
    if (m.thinking) chars += String(m.thinking).length;
    if (m.toolCalls?.length) chars += JSON.stringify(m.toolCalls).length;
  }
  return Math.ceil(chars / 4);
}

export function createAgentState({
  config,
  provider,
  model,
  meta,
  cwd,
  memoryFiles,
  systemMd = null,
  gitInfo,
  mcpManager = null,
  session = null,
}) {
  const sess = session || createSessionRecord({ cwd, providerId: provider.id, model });
  const msgs = repairInterruptedToolCalls(sess.messages || []);
  sess.messages = msgs;
  const usage = sess.usage || { inputTokens: 0, outputTokens: 0, contextTokens: 0, costUsd: 0, turns: 0 };
  if (!usage.contextTokens && msgs.length) {
    usage.contextTokens = estimateMessagesTokens(msgs);
  }
  return {
    config,
    provider,
    model,
    meta,
    cwd,
    memoryFiles,
    systemMd,
    gitInfo,
    mcpManager,
    agentMode: config.agentMode || 'build', // 'plan' | 'build'
    session: sess,
    messages: msgs,
    sessionAllowed: new Set(),
    usage,
    abortController: null,
    activeRequestController: null,
    subagents: [],
    subagentProfile: sess.subagentProfile || null,
    workPlan: sess.workPlan || null,
    nextSubagentProfile: null,
    subagentInbox: [],
    inboxWaiters: new Set(),
    backgroundJobs: new BackgroundJobManager(),
  };
}

export function summarizeToolArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'read_file' || name === 'read') {
    const off = args.offset ?? args.start_line;
    const range = off ? `:${off}${args.limit ? `+${args.limit}` : ''}` : '';
    return `${args.path}${range}`;
  }
  if (name === 'write_file' || name === 'write' || name === 'edit_file' || name === 'edit' || name === 'read_image' || name === 'read_gif') {
    return args.path || '';
  }
  if (name === 'ls') return args.path || '.';
  if (name === 'glob') return `${args.pattern}${args.path ? ` in ${args.path}` : ''}`;
  if (name === 'grep') return `/${args.pattern}/${args.glob ? ` (${args.glob})` : ''}`;
  if (name === 'bash') {
    const cmd = String(args.command || '').replace(/\s+/g, ' ');
    return cmd.length > 64 ? cmd.slice(0, 61) + '...' : cmd;
  }
  if (name === 'spawn_agents') {
    const roles = (args.tasks || []).map((t) => t.role).join(', ');
    return `${(args.tasks || []).length} agents (${roles})`;
  }
  return JSON.stringify(args).slice(0, 64);
}

function sendSubagentMessage(parentState, record, message, urgent, hooks) {
  const item = { from: record.role, agentId: record.id, message: String(message || '').trim(), urgent: Boolean(urgent), at: Date.now() };
  parentState.subagentInbox ||= [];
  parentState.subagentInbox.push(item);
  record.events.push({ type: 'message', text: `To main agent${urgent ? ' · urgent' : ''}: ${item.message}` });
  hooks.onSubagentMessage?.(item);
  hooks.onSubagentUpdate?.(record);
  for (const wake of [...(parentState.inboxWaiters || [])]) wake(item);
  if (item.urgent) parentState.activeRequestController?.abort(new Error(`Urgent update from ${record.role}`));
  return { output: `Sent ${urgent ? 'urgent ' : ''}update to the main agent.`, isError: false };
}

async function runSingleSubagent(parentState, task, signal, hooks, record) {
  const role = record.role;
  const profile = task.provider_id || task.model
    ? { ...(parentState.subagentProfile || {}), providerId: task.provider_id || parentState.subagentProfile?.providerId, model: task.model || parentState.subagentProfile?.model }
    : record.profile || parentState.subagentProfile || {};
  const providerId = profile.providerId || parentState.provider.id;
  const provider = resolveProvider(providerId, parentState.config);
  if (!provider) {
    record.status = 'error';
    record.statusText = 'Failed';
    record.error = `Subagent provider is not configured: ${providerId}`;
    record.events.push({ type: 'error', text: record.error });
    hooks.onSubagentUpdate?.(record);
    return `### Subagent: ${role}\n${record.error}`;
  }
  const model = profile.model || parentState.config.defaultModels?.[provider.id] || provider.defaultModel || parentState.model;
  const apiKey = resolveApiKey(provider, parentState.config);
  const meta = provider.id === parentState.provider.id && model === parentState.model
    ? parentState.meta
    : await getModelMetadata(provider, model, apiKey, parentState.config);
  record.providerId = provider.id;
  record.model = model;
  record.profile = { providerId: provider.id, model };
  const parentAgentMode = getWorkPlanAgentMode(parentState);
  const allowWrites = parentAgentMode === 'build' && Boolean(task.allow_writes || (parentState.workPlan?.status === 'active' && parentState.workPlan.allowAllTools));
  const mcpTools = parentState.mcpManager ? parentState.mcpManager.getToolDefinitions() : [];
  const tools = getActiveToolDefinitions({
    agentMode: parentAgentMode,
    mcpTools,
    isSubagent: true,
    allowSubagentWrites: allowWrites,
  });
  const subMessages = [{ role: 'user', content: task.prompt }];
  record.messages = subMessages;
  const subThinking = getActiveThinking(parentState.config, provider, model, meta);
  const systemPrompt = [
    `You are a focused subagent (${role}) spawned by fast-code in ${parentState.cwd}.`,
    `Current date and time (live system clock): ${formatDateTimeContext()}. Use this as authoritative context for dates and relative-time questions.`,
    'Complete the assigned subtask accurately using available tools and return a concise, factual summary.',
    parentState.systemMd ? `\nOPERATOR SYSTEM INSTRUCTIONS:\n${parentState.systemMd.content}` : '',
    parentState.memoryFiles?.length
      ? `\nProject memory:\n${parentState.memoryFiles.map((m) => `--- ${m.path} ---\n${m.content}`).join('\n\n')}`
      : '',
  ].join('\n');

  const update = () => hooks.onSubagentUpdate?.(record);
  let finalText = '';
  let step = 0;
  try {
    record.status = 'running';
    update();
    while (!signal?.aborted) {
      record.step = ++step;
      record.statusText = step === 1 ? 'Thinking' : 'Continuing';
      update();
      const res = await streamChat({
        provider,
        apiKey,
        model,
        systemPrompt,
        messages: subMessages,
        tools,
        temperature: parentState.config.temperature,
        maxTokens: parentState.config.maxTokens,
        thinkingConfig: subThinking.request,
        signal,
        onText: (chunk) => {
          record.currentText = (record.currentText || '') + chunk;
          record.statusText = 'Responding';
          update();
        },
      });
      record.currentText = '';

      if (res.usage) {
        parentState.usage.inputTokens += res.usage.inputTokens || 0;
        parentState.usage.outputTokens += res.usage.outputTokens || 0;
        const cost = estimateCost(meta, res.usage);
        if (cost != null) parentState.usage.costUsd += cost;
      }

      const msg = { role: 'assistant', content: res.content || '', thinking: res.thinking || '', toolCalls: res.toolCalls || [] };
      if (res._geminiParts) msg._geminiParts = res._geminiParts;
      if (res._anthropicBlocks) msg._anthropicBlocks = res._anthropicBlocks;
      subMessages.push(msg);
      if (res.content) {
        finalText = res.content;
        record.events.push({ type: 'assistant', text: res.content });
        update();
      }
      if (!res.toolCalls?.length) break;

      for (const tc of res.toolCalls) {
        if (signal?.aborted) break;
        const summary = summarizeToolArgs(tc.name, tc.args);
        record.statusText = `Running ${tc.name}`;
        record.events.push({ type: 'tool', text: `${tc.name} · ${summary}` });
        hooks.onSubagentStep?.(role, tc.name, summary);
        update();
        let out;
        if (!tools.some((tool) => tool.name === tc.name) || !isToolAllowedInMode(tc.name, parentAgentMode)) {
          out = { output: `Denied: ${tc.name} is not enabled for this subagent task.`, isError: true };
        } else if (!(await authorizeWithQueue(parentState, tc, hooks, `[${role}] ${summary}`))) {
          out = { output: 'Denied: explicit approval was not granted.', isError: true };
        } else {
          out = await executeTool(tc.name, tc.args, {
            cwd: parentState.cwd,
            signal,
            state: parentState,
            mcpManager: parentState.mcpManager,
            backgroundJobs: parentState.backgroundJobs,
            owner: record.id,
            notifyParent: (args) => sendSubagentMessage(parentState, record, args.message, args.urgent, hooks),
          });
        }
        subMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: out.output,
          isError: out.isError,
          ...(out.attachments ? { attachments: out.attachments } : {}),
        });
        record.events.push({ type: out.isError ? 'error' : 'result', text: String(out.output || '').slice(0, 4000) });
        update();
      }
    }
    record.status = signal?.aborted ? 'interrupted' : 'completed';
    record.statusText = record.status === 'interrupted' ? 'Interrupted' : 'Completed';
  } catch (error) {
    record.status = signal?.aborted || error.name === 'AbortError' ? 'interrupted' : 'error';
    record.statusText = record.status === 'interrupted' ? 'Interrupted' : 'Failed';
    record.error = error.message || String(error);
    if (record.status === 'error') record.events.push({ type: 'error', text: record.error });
  }
  update();
  return `### Subagent: ${role}\n${record.status === 'interrupted' ? '(interrupted)' : finalText || record.error || '(no response)'}`;
}

function drainSubagentInbox(state) {
  const updates = state.subagentInbox?.splice(0) || [];
  if (!updates.length) return false;
  const text = updates.map((item) => `[${item.urgent ? 'URGENT ' : ''}SUBAGENT ${item.from}]: ${item.message}`).join('\n');
  state.messages.push({ role: 'user', content: `Subagent update(s) for the main agent:\n${text}\nHandle these messages and continue the current task.` });
  return true;
}

async function persistAgentState(state) {
  state.session.messages = state.messages;
  state.session.usage = state.usage;
  state.session.subagentProfile = state.subagentProfile || null;
  state.session.workPlan = state.workPlan || null;
  await saveSession(state.session).catch(() => {});
}

export async function runAgentTurn(state, userText, hooks = {}) {
  const abortCtrl = new AbortController();
  state.abortController = abortCtrl;
  state.subagentInbox ||= [];
  state.inboxWaiters ||= new Set();
  state.backgroundJobs ||= new BackgroundJobManager();
  state.workPlan ||= state.session.workPlan || null;
  state.runStartedAt = Date.now();
  state.goalTimeLimitReached = false;
  let goalDeadlineTimer = null;
  const scheduleGoalDeadline = () => {
    if (goalDeadlineTimer || state.workPlan?.status !== 'active') return;
    const remainingMs = Math.max(0, MAX_LONG_RUN_MS - (Date.now() - state.runStartedAt));
    goalDeadlineTimer = setTimeout(() => {
      if (state.workPlan?.status !== 'active') return;
      state.goalTimeLimitReached = true;
      hooks.onNotice?.('warn', 'Goal run reached its 12-hour safety window. Progress is checkpointed; use /goal resume to authorize continuation.');
      abortCtrl.abort(new Error('Goal run reached its 12-hour safety window.'));
    }, remainingMs);
    goalDeadlineTimer.unref?.();
  };
  if (state.workPlan?.status === 'active') {
    scheduleGoalDeadline();
    state.workPlan.runCount = (state.workPlan.runCount || 0) + 1;
    state.workPlan.lastRunStartedAt = state.runStartedAt;
  }
  state.messages.push({
    role: 'user',
    content: formatAttachedImageContext(userText, hooks.attachments),
    ...(hooks.attachments?.length ? { attachments: hooks.attachments } : {}),
  });
  drainSubagentInbox(state);
  state.session.messages = state.messages;
  state.session.providerId = state.provider.id;
  state.session.model = state.model;
  await persistAgentState(state);

  // Pick up SYSTEM.md / AGENTS.md edits without restarting the TUI. The abort
  // controller is already published so Esc works even during this refresh.
  await refreshProjectContext(state).catch(() => {});
  let lastErrorCallSig = '';
  let repeatErrCount = 0;
  let step = 0;

  try {
    while (!abortCtrl.signal.aborted) {
      if (state.workPlan?.status === 'active' && Date.now() - state.runStartedAt >= MAX_LONG_RUN_MS) {
        hooks.onNotice?.('warn', 'Goal run reached its 12-hour safety window. Progress is checkpointed; use /goal resume to continue.');
        break;
      }
      step++;
      drainSubagentInbox(state);

      const contextLimit = Number(state.meta?.contextLength) || 128_000;
      if (state.messages.length >= 8 && estimateMessagesTokens(state.messages) >= contextLimit * AUTO_COMPACT_RATIO) {
        try {
          const compacted = await compactConversation(state);
          if (compacted.compacted) hooks.onNotice?.('info', `Automatically compacted conversation context (${compacted.beforeCount} → ${compacted.afterCount} messages); durable work-plan progress was retained.`);
          else hooks.onNotice?.('warn', `Automatic context compaction was skipped: ${compacted.reason}`);
        } catch (error) {
          hooks.onNotice?.('warn', `Automatic compaction failed; continuing with current context: ${error.message || error}`);
        }
      }

      const apiKey = resolveApiKey(state.provider, state.config);
      const mcpTools = state.mcpManager ? state.mcpManager.getToolDefinitions() : [];
      const agentMode = getWorkPlanAgentMode(state);
      const activeTools = getActiveToolDefinitions({
        agentMode,
        mcpTools,
      });

      let systemPrompt = buildSystemPrompt({
        cwd: state.cwd,
        memoryFiles: state.memoryFiles,
        systemMd: state.systemMd,
        gitInfo: state.gitInfo,
        model: state.model,
        provider: state.provider,
        agentMode,
        mcpTools,
      });
      const providerOptions = listAllProviders(state.config).map((provider) => `${provider.id} (${provider.label})`).join(', ');
      systemPrompt += `\n\nSubagent orchestration: available provider IDs are ${providerOptions}. Use configure_subagents to set a session default or one-batch temporary provider/model; spawn_agents task fields provider_id/model are per-task overrides. Spawned agents have separate message histories. Background commands return job IDs; use wait_command/command_status/stop_command. Use wait_agents to pause; notify_parent with urgent=true interrupts this response and wakes you with the message.`;
      if (state.subagentProfile) systemPrompt += `\nCurrent subagent default: ${state.subagentProfile.providerId} / ${state.subagentProfile.model}.`;
      systemPrompt += '\n\nLong-running work: use manage_work to create a durable task plan for substantial multi-step goals, record observable evidence for completed tasks, and checkpoint files/tests/decisions/next steps at each meaningful milestone. For an active plan, keep working autonomously across tool/model steps rather than returning a premature final answer. Pause the plan when blocked, waiting for user input, or when an approval is declined. Resume active work plans from their persisted checkpoint; never claim completion without verified acceptance criteria. For goals that build or materially change a game, app, website, or user-facing UI, create implementation, polish, and relevant run/playtest verification tasks; do not stop after a minimal artifact or compile. Launch and exercise the actual product, inspect the result, fix issues, and iterate. For organizational, file-management, research, or administrative goals, define acceptance criteria for the requested outcome, inspect the resulting state, and do not impose unrelated browser/playtest/test requirements. Save relevant observed evidence in a checkpoint. Pause only when genuinely blocked or awaiting the user.\n\nPermanent memory: .fast-code/MEMORY.md is the structured, cross-session repository memory (with ~/.fast-code/MEMORY.md for global notes). Current memory files are reloaded from disk at the start of every user turn; always search/review those injected notes before answering or acting, and call manage_memory(action=read) if relevant memory is missing or may have changed. When you discover verified, durable architecture, commands, conventions, decisions, explicit user preferences, or recurring pitfalls that will help future tasks, autonomously use manage_memory to add or update a concise note under the matching topic. Read and deduplicate before adding; correct stale notes and remove obsolete ones. Never save secrets, credentials, private data, or temporary task chatter. Keep this memory small and factual.';
      if (state.workPlan && ['active', 'paused', 'blocked'].includes(state.workPlan.status)) systemPrompt += `\n\n${formatWorkPlanForPrompt(state.workPlan)}`;

      const activeThinking = getActiveThinking(state.config, state.provider, state.model, state.meta);

      hooks.onStatus?.(step === 0 ? 'Thinking' : 'Continuing', state.workPlan?.allowAllTools ? 'GOAL · ALL TOOLS' : agentMode.toUpperCase());
      const assistantView = hooks.onAssistantStart?.() || null;
      const requestController = new AbortController();
      const abortRequest = () => requestController.abort(abortCtrl.signal.reason);
      if (abortCtrl.signal.aborted) abortRequest();
      else abortCtrl.signal.addEventListener('abort', abortRequest, { once: true });
      state.activeRequestController = requestController;
      let result;
      try {
        result = await streamChat({
          provider: state.provider,
          apiKey,
          model: state.model,
          systemPrompt,
          messages: state.messages,
          tools: activeTools,
          temperature: state.config.temperature,
          maxTokens: state.config.maxTokens,
          thinkingConfig: activeThinking.request,
          signal: requestController.signal,
          onThinking: (chunk) => hooks.onAssistantThinking?.(assistantView, chunk),
          onText: (chunk) => hooks.onAssistantText?.(assistantView, chunk),
        });
      } catch (error) {
        state.activeRequestController = null;
        abortCtrl.signal.removeEventListener('abort', abortRequest);
        if (abortCtrl.signal.aborted) throw error;
        if (state.subagentInbox.length) {
          const partial = { role: 'assistant', content: assistantView?.text || '', thinking: assistantView?.thinking || '', toolCalls: [] };
          if (partial.content || partial.thinking) state.messages.push(partial);
          hooks.onAssistantDone?.(assistantView, 'Interrupted for a subagent update');
          drainSubagentInbox(state);
          continue;
        }
        throw error;
      } finally {
        state.activeRequestController = null;
        abortCtrl.signal.removeEventListener('abort', abortRequest);
      }

      if (requestController.signal.aborted && !abortCtrl.signal.aborted && state.subagentInbox.length) {
        const partial = { role: 'assistant', content: assistantView?.text || '', thinking: assistantView?.thinking || '', toolCalls: [] };
        if (partial.content || partial.thinking) state.messages.push(partial);
        hooks.onAssistantDone?.(assistantView, 'Interrupted for a subagent update');
        drainSubagentInbox(state);
        continue;
      }

      if (result.usage) {
        const turnIn = result.usage.inputTokens || 0;
        const turnOut = result.usage.outputTokens || 0;
        state.usage.inputTokens += turnIn;
        state.usage.outputTokens += turnOut;
        // Current active context window occupancy = latest turn's input + output tokens
        state.usage.contextTokens = turnIn + turnOut || estimateMessagesTokens(state.messages);
        const stepCost = estimateCost(state.meta, result.usage);
        if (stepCost != null) state.usage.costUsd += stepCost;
      } else {
        state.usage.contextTokens = estimateMessagesTokens(state.messages);
      }
      state.usage.turns += 1;

      const usageLine = result.usage
        ? `⚡ ${formatTokens(result.usage.inputTokens)} in / ${formatTokens(result.usage.outputTokens)} out${
            state.usage.costUsd > 0 ? ` · ~$${state.usage.costUsd.toFixed(4)}` : ''
          }`
        : '';
      hooks.onAssistantDone?.(assistantView, usageLine);

      const assistantMsg = {
        role: 'assistant',
        content: result.content || '',
        thinking: result.thinking || '',
        toolCalls: result.toolCalls || [],
      };
      if (result._geminiParts) assistantMsg._geminiParts = result._geminiParts;
      if (result._anthropicBlocks) assistantMsg._anthropicBlocks = result._anthropicBlocks;
      state.messages.push(assistantMsg);

      await persistAgentState(state);

      if (!result.toolCalls || result.toolCalls.length === 0) {
        if (state.workPlan?.status === 'active') {
          const completed = state.workPlan.tasks.filter((task) => task.status === 'completed').length;
          hooks.onStatus?.('Mission active', `${completed}/${state.workPlan.tasks.length} tasks complete`);
          state.messages.push({ role: 'user', content: `The work plan is still active (${completed}/${state.workPlan.tasks.length} tasks complete). Continue with unfinished tasks and satisfy their stated acceptance criteria. Require tests/build/browser/playtest only for software/product goals that actually call for runtime verification; for organizational or administrative work, inspect the resulting state with relevant tools and record that observed result without inventing unrelated tests. If genuinely blocked or awaiting the user, use manage_work action=pause and explain why.` });
          await persistAgentState(state);
          continue;
        }
        break;
      }

      let stopAfterToolBatch = false;
      for (const tc of result.toolCalls) {
        if (abortCtrl.signal.aborted) break;

        if (tc.parseError) {
          state.messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: `Malformed JSON arguments for ${tc.name}: ${tc.args?._raw || ''}. Emit valid JSON once.`,
            isError: true,
          });
          continue;
        }

        const callSig = `${tc.name}:${JSON.stringify(tc.args)}`;
        if (callSig === lastErrorCallSig && repeatErrCount >= 1) {
          state.messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: 'Duplicate failing tool call blocked. Try a different approach or explain the issue.',
            isError: true,
          });
          continue;
        }

        const summary = summarizeToolArgs(tc.name, tc.args);
        const toolView = hooks.onToolStart?.(tc, summary) || null;

        if (!isToolAllowedInMode(tc.name, agentMode)) {
          hooks.onToolDone?.(toolView, { output: 'Blocked: PLAN mode is read-only.', isError: true });
          state.messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: 'Blocked: you are in PLAN mode. Do not write or save files. Put the full plan as normal markdown text in the chat reply.',
            isError: true,
          });
          continue;
        }
        const allowed = await authorizeWithQueue(state, tc, hooks, summary);

        if (!allowed) {
          hooks.onToolDone?.(toolView, { output: 'Denied: explicit approval was not granted.', isError: true });
          state.messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: 'Tool execution denied by user.',
            isError: true,
          });
          continue;
        }

        hooks.onStatus?.(`Running ${tc.name}`, summary);
        const res = await executeTool(tc.name, tc.args, {
          cwd: state.cwd,
          signal: abortCtrl.signal,
          state,
          mcpManager: state.mcpManager,
          backgroundJobs: state.backgroundJobs,
          owner: 'main',
          runSubagents: async (tasks, options = {}) => {
            const limited = (tasks || []).slice(0, 4);
            if (!limited.length) return { output: 'No subagent tasks provided.', isError: true };
            state.subagents ||= [];
            const batchProfile = state.nextSubagentProfile || state.subagentProfile;
            state.nextSubagentProfile = null;
            const records = limited.map((task, index) => {
              const controller = new AbortController();
              const abortChild = () => controller.abort(abortCtrl.signal.reason);
              if (abortCtrl.signal.aborted) abortChild();
              else abortCtrl.signal.addEventListener('abort', abortChild, { once: true });
              const record = {
                id: `agent-${Date.now().toString(36)}-${state.subagents.length + index + 1}`,
                role: task.role || `Subagent ${index + 1}`,
                prompt: task.prompt || '',
                profile: batchProfile ? { ...batchProfile } : null,
                status: 'queued',
                statusText: 'Queued',
                step: 0,
                events: [],
                currentText: '',
                startedAt: Date.now(),
                controller,
              };
              state.subagents.push(record);
              hooks.onSubagentStart?.(record);
              record.promise = runSingleSubagent(state, task, controller.signal, hooks, record)
                .then((output) => {
                  record.result = output;
                  return output;
                })
                .catch((error) => {
                  record.status = 'error';
                  record.statusText = 'Failed';
                  record.error = error.message || String(error);
                  hooks.onSubagentUpdate?.(record);
                  return `### Subagent: ${record.role}\n${record.error}`;
                })
                .finally(() => abortCtrl.signal.removeEventListener('abort', abortChild));
              return record;
            });
            hooks.onStatus?.(`Spawned ${records.length} subagents`, records.map((record) => record.role).join(', '));
            if (options.background !== false) {
              return {
                output: `Started ${records.length} subagent(s) in parallel: ${records.map((record) => `${record.id} (${record.role})`).join(', ')}. Continue working or call wait_agents when you need their results.`,
                isError: false,
              };
            }
            const outputs = await Promise.all(records.map((record) => record.promise));
            return { output: outputs.join('\n\n'), isError: false };
          },
          manageMemory: async (args = {}) => {
            const result = await managePermanentMemory(state.cwd, args);
            if (!result.isError && args.action !== 'read') await refreshProjectContext(state).catch(() => {});
            hooks.onMemoryUpdate?.(args.action, result);
            return result;
          },
          manageWork: async (args = {}) => {
            if (args.action === 'complete' && requiresRunVerification(state.workPlan) && !hasSuccessfulVerificationExecution(state.messages)) {
              return {
                output: 'This is a software/product goal, so completion requires an actually successful relevant test, build, launch, browser check, or playtest recorded in the session. Run and inspect that verification, then checkpoint the result.',
                isError: true,
              };
            }
            if (args.action === 'complete' && !requiresRunVerification(state.workPlan) && !hasSuccessfulWorkspaceAction(state.messages)) {
              return {
                output: 'Before completing this organizational/administrative goal, use a relevant workspace tool to inspect or make the requested change and record its observed result. Do not run unrelated tests or open a browser.',
                isError: true,
              };
            }
            const result = applyWorkPlanAction(state.workPlan, args);
            if (result.plan) state.workPlan = result.plan;
            if (args.action === 'create' && !result.isError && state.workPlan && state.goalAutoApprovePending === 'enabled') {
              state.workPlan.allowAllTools = true;
            }
            if (args.action === 'create' && !result.isError) state.goalAutoApprovePending = null;
            scheduleGoalDeadline();
            state.session.workPlan = state.workPlan || null;
            hooks.onWorkPlanUpdate?.(state.workPlan, args.action);
            hooks.onStatus?.(state.workPlan?.status === 'active' ? 'Long-running mission' : `Work plan ${state.workPlan?.status || 'not started'}`, state.workPlan ? `${state.workPlan.tasks.filter((task) => task.status === 'completed').length}/${state.workPlan.tasks.length} tasks complete` : '');
            return { output: result.output, isError: result.isError };
          },
          configureSubagents: async (args = {}) => {
            const scope = args.scope || 'session';
            if (scope === 'clear') {
              state.subagentProfile = null;
              state.nextSubagentProfile = null;
              state.session.subagentProfile = null;
              return { output: 'Cleared the subagent provider/model profile; subagents now inherit the main agent settings.', isError: false };
            }
            const prior = scope === 'next_batch' ? state.nextSubagentProfile || state.subagentProfile : state.subagentProfile;
            const providerId = args.provider_id || prior?.providerId || state.provider.id;
            const provider = resolveProvider(providerId, state.config);
            if (!provider) return { output: `Provider is not configured: ${providerId}`, isError: true };
            const model = args.model || (prior?.providerId === providerId ? prior.model : '') || state.config.defaultModels?.[providerId] || provider.defaultModel || state.model;
            if (!model) return { output: `No model is configured for provider ${providerId}. Specify model explicitly.`, isError: true };
            const profile = { providerId, model };
            if (scope === 'next_batch') {
              state.nextSubagentProfile = profile;
              return { output: `Temporary subagent profile set for the next spawn_agents batch: ${providerId} / ${model}.`, isError: false };
            }
            state.subagentProfile = profile;
            state.session.subagentProfile = profile;
            return { output: `Session default subagent profile set to ${providerId} / ${model}.`, isError: false };
          },
          waitSubagents: async ({ ids, timeout_ms: timeoutMs } = {}) => {
            const selected = (state.subagents || []).filter((record) =>
              Array.isArray(ids) && ids.length > 0
                ? ids.includes(record.id)
                : ['running', 'queued'].includes(record.status) || !record.reported
            );
            if (!selected.length) return { output: 'No active or unreported subagent sessions.', isError: false };
            const pending = selected.filter((record) => record.status === 'running' || record.status === 'queued');
            let wakeMessage = null;
            let wake;
            let timer;
            const timeout = Math.min(300_000, Math.max(0, Number(timeoutMs) || 30_000));
            const wakePromise = new Promise((resolve) => {
              wake = (item) => { wakeMessage = item; resolve('message'); };
              state.inboxWaiters.add(wake);
            });
            const timeoutPromise = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeout); });
            const completionPromise = Promise.all(pending.map((record) => record.promise)).then(() => 'complete');
            const result = pending.length ? await Promise.race([completionPromise, wakePromise, timeoutPromise]) : 'complete';
            clearTimeout(timer);
            state.inboxWaiters.delete(wake);
            const summaries = selected.map((record) => {
              if (!['running', 'queued'].includes(record.status)) record.reported = true;
              return `${record.id} · ${record.role} · ${record.status}${record.result ? `\n${record.result}` : ''}`;
            }).join('\n\n');
            return { output: `${result === 'message' ? `Woken by ${wakeMessage.from}${wakeMessage.urgent ? ' (urgent)' : ''}: ${wakeMessage.message}\n\n` : ''}${result === 'timeout' ? `Wait timed out after ${timeout}ms; agents continue in background.\n\n` : ''}${summaries}`, isError: false };
          },
        });

        if (res.isError) {
          if (callSig === lastErrorCallSig) repeatErrCount++;
          else {
            lastErrorCallSig = callSig;
            repeatErrCount = 1;
          }
        } else {
          lastErrorCallSig = '';
          repeatErrCount = 0;
        }

        hooks.onToolDone?.(toolView, res);

        state.messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: res.output,
          isError: res.isError,
          ...(res.diffLines ? { diffLines: res.diffLines } : {}),
          ...(res.attachments ? { attachments: res.attachments } : {}),
        });
        await persistAgentState(state);
        if (['paused', 'cancelled'].includes(state.workPlan?.status)) {
          stopAfterToolBatch = true;
          break;
        }
      }
      if (stopAfterToolBatch) break;
    }
    if (state.workPlan?.status === 'active' && Date.now() - state.runStartedAt >= MAX_LONG_RUN_MS) {
      const remaining = state.workPlan.tasks.filter((task) => task.status !== 'completed').map((task) => `${task.id}: ${task.title}`);
      const checkpoint = {
        at: Date.now(),
        summary: 'Automatically checkpointed at the 12-hour safety window; work plan remains active and can be continued by the user.',
        currentTaskId: '',
        filesChanged: [],
        decisions: [],
        testsRun: [],
        nextSteps: remaining,
        blockers: [],
      };
      state.workPlan.checkpoints ||= [];
      state.workPlan.checkpoints.push(checkpoint);
      state.workPlan.checkpoints = state.workPlan.checkpoints.slice(-30);
      state.workPlan.latestCheckpoint = checkpoint;
      state.workPlan.updatedAt = checkpoint.at;
      hooks.onNotice?.('warn', `Long-run checkpoint saved. ${remaining.length} task(s) remain; send “continue” to resume.`);
    }
  } catch (err) {
    if (state.goalTimeLimitReached) {
      // The active goal is checkpointed below and can continue only after the user resumes it.
    } else if (err.name === 'AbortError' || abortCtrl.signal.aborted) {
      hooks.onNotice?.('warn', 'Generation interrupted (Esc / Ctrl+C).');
    } else {
      hooks.onNotice?.('error', err.message);
    }
  } finally {
    if (goalDeadlineTimer) clearTimeout(goalDeadlineTimer);
    state.abortController = null;
    state.goalAutoApprovePending = null;
    hooks.onStatus?.(null, '');
    await persistAgentState(state);
    state.runStartedAt = null;
  }
}

export async function compactConversation(state) {
  if (state.messages.length < 8) {
    return { compacted: false, reason: 'Conversation is too short to compact safely (need >= 8 messages).' };
  }
  const apiKey = resolveApiKey(state.provider, state.config);
  const lastToolCall = state.messages.findLastIndex((message) => message.role === 'assistant' && message.toolCalls?.length);
  const keepFrom = lastToolCall >= 2 ? lastToolCall : Math.max(2, state.messages.length - 8);
  const toSummarize = state.messages.slice(0, keepFrom);
  const tail = state.messages.slice(keepFrom);
  if (!toSummarize.length) return { compacted: false, reason: 'No earlier complete conversation segment can be compacted safely.' };
  const transcriptMessages = toSummarize.length > 260
    ? [...toSummarize.slice(0, 2), { role: 'user', content: `[${toSummarize.length - 258} intermediate messages omitted; preserve earlier compacted summary and authoritative work plan.]` }, ...toSummarize.slice(-256)]
    : toSummarize;

  const transcript = transcriptMessages
    .map((m) => {
      if (m.role === 'tool') return `[TOOL ${m.toolName}]: ${String(m.content).slice(0, 500)}`;
      const tcs = m.toolCalls?.length ? ` [calls: ${m.toolCalls.map((t) => t.name).join(', ')}]` : '';
      return `[${m.role.toUpperCase()}]${tcs}: ${String(m.content || '').slice(0, 1200)}`;
    })
    .join('\n');

  const res = await streamChat({
    provider: state.provider,
    apiKey,
    model: state.model,
    systemPrompt:
      `Summarize this coding session concisely and factually. Preserve the original user goal, constraints, modified files, decisions, errors, exact verification results, blockers, and next steps. Do not claim work or tests that are not present in the transcript.\n\n${state.workPlan ? `Authoritative durable work plan (retain task IDs/status/evidence/checkpoint exactly):\n${formatWorkPlanForPrompt(state.workPlan)}` : ''}`,
    messages: [{ role: 'user', content: `Compact this session transcript:\n\n${transcript}` }],
    tools: [],
    temperature: 0.1,
    maxTokens: 2048,
  });

  const beforeCount = state.messages.length;
  state.messages = [
    { role: 'user', content: `[Compacted Session Summary]\n${res.content}` },
    { role: 'assistant', content: 'Understood. I have the compacted context and am ready to continue.' },
    ...tail,
  ];
  state.session.messages = state.messages;
  await persistAgentState(state);
  return {
    compacted: true,
    beforeCount,
    afterCount: state.messages.length,
    summaryPreview: (res.content || '').slice(0, 260),
  };
}
