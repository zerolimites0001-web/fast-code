import { estimateCost } from '../providers/metadata.js';
import { streamChat } from '../providers/index.js';
import { resolveApiKey } from '../providers/registry.js';
import { createSessionRecord, saveSession } from '../storage/sessions.js';
import { authorizeTool, executeTool, getActiveToolDefinitions, isToolAllowedInMode } from '../tools/index.js';
import { formatTokens } from '../utils/format.js';
import { buildSystemPrompt, refreshProjectContext } from './memory.js';
import { getActiveThinking } from '../providers/thinking.js';

const MAX_AGENT_STEPS = 25;
const MAX_SUBAGENT_STEPS = 10;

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
  const msgs = sess.messages || [];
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
    subagents: [],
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

async function runSingleSubagent(parentState, task, signal, hooks, record) {
  const role = record.role;
  const allowWrites = parentState.agentMode === 'build' && Boolean(task.allow_writes);
  const apiKey = resolveApiKey(parentState.provider, parentState.config);
  const mcpTools = parentState.mcpManager ? parentState.mcpManager.getToolDefinitions() : [];
  const tools = getActiveToolDefinitions({
    agentMode: parentState.agentMode,
    mcpTools,
    isSubagent: true,
    allowSubagentWrites: allowWrites,
  });
  const subMessages = [{ role: 'user', content: task.prompt }];
  const subThinking = getActiveThinking(parentState.config, parentState.provider, parentState.model, parentState.meta);
  const systemPrompt = [
    `You are a focused subagent (${role}) spawned by fast-code in ${parentState.cwd}.`,
    'Complete the assigned subtask accurately using available tools and return a concise, factual summary.',
    parentState.systemMd ? `\nOPERATOR SYSTEM INSTRUCTIONS:\n${parentState.systemMd.content}` : '',
    parentState.memoryFiles?.length
      ? `\nProject memory:\n${parentState.memoryFiles.map((m) => `--- ${m.path} ---\n${m.content}`).join('\n\n')}`
      : '',
  ].join('\n');

  const update = () => hooks.onSubagentUpdate?.(record);
  let finalText = '';
  try {
    record.status = 'running';
    update();
    for (let step = 0; step < MAX_SUBAGENT_STEPS; step++) {
      if (signal?.aborted) break;
      record.step = step + 1;
      record.statusText = step === 0 ? 'Thinking' : 'Continuing';
      update();
      const res = await streamChat({
        provider: parentState.provider,
        apiKey,
        model: parentState.model,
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
        const cost = estimateCost(parentState.meta, res.usage);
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
        const out = await executeTool(tc.name, tc.args, {
          cwd: parentState.cwd,
          signal,
          state: parentState,
          mcpManager: parentState.mcpManager,
        });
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

export async function runAgentTurn(state, userText, hooks = {}) {
  const abortCtrl = new AbortController();
  state.abortController = abortCtrl;
  state.messages.push({ role: 'user', content: userText });
  state.session.messages = state.messages;
  state.session.providerId = state.provider.id;
  state.session.model = state.model;

  // Pick up SYSTEM.md / AGENTS.md edits without restarting the TUI. The abort
  // controller is already published so Esc works even during this refresh.
  await refreshProjectContext(state).catch(() => {});
  let lastErrorCallSig = '';
  let repeatErrCount = 0;

  try {
    for (let step = 0; step < MAX_AGENT_STEPS; step++) {
      if (abortCtrl.signal.aborted) break;

      const apiKey = resolveApiKey(state.provider, state.config);
      const mcpTools = state.mcpManager ? state.mcpManager.getToolDefinitions() : [];
      const activeTools = getActiveToolDefinitions({
        agentMode: state.agentMode,
        mcpTools,
      });

      const systemPrompt = buildSystemPrompt({
        cwd: state.cwd,
        memoryFiles: state.memoryFiles,
        systemMd: state.systemMd,
        gitInfo: state.gitInfo,
        model: state.model,
        provider: state.provider,
        agentMode: state.agentMode,
        mcpTools,
      });

      const activeThinking = getActiveThinking(state.config, state.provider, state.model, state.meta);

      hooks.onStatus?.(step === 0 ? 'Thinking' : 'Continuing', state.agentMode.toUpperCase());
      const assistantView = hooks.onAssistantStart?.() || null;

      const result = await streamChat({
        provider: state.provider,
        apiKey,
        model: state.model,
        systemPrompt,
        messages: state.messages,
        tools: activeTools,
        temperature: state.config.temperature,
        maxTokens: state.config.maxTokens,
        thinkingConfig: activeThinking.request,
        signal: abortCtrl.signal,
        onThinking: (chunk) => {
          hooks.onAssistantThinking?.(assistantView, chunk);
        },
        onText: (chunk) => {
          hooks.onAssistantText?.(assistantView, chunk);
        },
      });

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

      if (!result.toolCalls || result.toolCalls.length === 0) {
        break;
      }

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

        if (!isToolAllowedInMode(tc.name, state.agentMode)) {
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
        const allowed = await authorizeTool(
          tc,
          state.config.permissionMode,
          state.sessionAllowed,
          hooks.askPermission,
          summary
        );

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
          runSubagents: async (tasks) => {
            const limited = (tasks || []).slice(0, 4);
            if (!limited.length) return { output: 'No subagent tasks provided.', isError: true };
            state.subagents ||= [];
            hooks.onStatus?.(`Running ${limited.length} subagents`, limited.map((t) => t.role).join(', '));
            const outputs = await Promise.all(limited.map((task, index) => {
              const controller = new AbortController();
              const abortChild = () => controller.abort(abortCtrl.signal.reason);
              if (abortCtrl.signal.aborted) abortChild();
              else abortCtrl.signal.addEventListener('abort', abortChild, { once: true });
              const record = {
                id: `agent-${Date.now()}-${state.subagents.length + index + 1}`,
                role: task.role || `Subagent ${index + 1}`,
                prompt: task.prompt || '',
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
              return runSingleSubagent(state, task, controller.signal, hooks, record)
                .finally(() => abortCtrl.signal.removeEventListener('abort', abortChild));
            }));
            return { output: outputs.join('\n\n'), isError: false };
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
      }
    }
  } catch (err) {
    if (err.name === 'AbortError' || abortCtrl.signal.aborted) {
      hooks.onNotice?.('warn', 'Generation interrupted (Esc / Ctrl+C).');
    } else {
      hooks.onNotice?.('error', err.message);
    }
  } finally {
    state.abortController = null;
    hooks.onStatus?.(null, '');
    state.session.usage = state.usage;
    state.session.messages = state.messages;
    await saveSession(state.session).catch(() => {});
  }
}

export async function compactConversation(state) {
  if (state.messages.length < 4) {
    return { compacted: false, reason: 'Conversation too short to compact (need >= 4 messages).' };
  }
  const apiKey = resolveApiKey(state.provider, state.config);
  const keepTail = 2;
  const toSummarize = state.messages.slice(0, -keepTail);
  const tail = state.messages.slice(-keepTail);

  const transcript = toSummarize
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
      'Summarize this coding session concisely: preserve user goals, modified files, key decisions, errors, and next steps.',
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
  await saveSession(state.session).catch(() => {});
  return {
    compacted: true,
    beforeCount,
    afterCount: state.messages.length,
    summaryPreview: (res.content || '').slice(0, 260),
  };
}
