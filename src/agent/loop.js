import { estimateCost } from '../config/metadata.js';
import { resolveApiKey } from '../config/providers.js';
import { streamChat } from '../providers/index.js';
import { executeTool, needsPermission, TOOL_DEFINITIONS } from '../tools/index.js';
import { c, formatTokens, paint, Spinner } from '../ui/ansi.js';
import { StreamMarkdown } from '../ui/markdown.js';
import { buildSystemPrompt } from './memory.js';

const MAX_AGENT_STEPS = 25;

export function createAgentState({ config, provider, model, meta, cwd, memoryFiles, gitInfo }) {
  return {
    config,
    provider,
    model,
    meta,
    cwd,
    memoryFiles,
    gitInfo,
    messages: [],
    sessionAllowed: new Set(),
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 },
  };
}

function summarizeToolArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'read') {
    const range = args.start_line ? `:${args.start_line}-${args.end_line || ''}` : '';
    return `${args.path}${range}`;
  }
  if (name === 'write' || name === 'edit') return args.path || '';
  if (name === 'ls') return args.path || '.';
  if (name === 'glob') return `${args.pattern}${args.path ? ` in ${args.path}` : ''}`;
  if (name === 'grep') return `/${args.pattern}/${args.glob ? ` (${args.glob})` : ''}`;
  if (name === 'bash') {
    const cmd = String(args.command || '').replace(/\s+/g, ' ');
    return cmd.length > 72 ? cmd.slice(0, 69) + '...' : cmd;
  }
  return JSON.stringify(args).slice(0, 72);
}

export async function runAgentTurn(state, userText, hooks = {}) {
  state.messages.push({ role: 'user', content: userText });

  const abortCtrl = new AbortController();
  const onSigInt = () => abortCtrl.abort();
  process.once('SIGINT', onSigInt);

  try {
    for (let step = 0; step < MAX_AGENT_STEPS; step++) {
      if (abortCtrl.signal.aborted) break;

      const apiKey = resolveApiKey(state.provider, state.config);
      const systemPrompt = buildSystemPrompt({
        cwd: state.cwd,
        memoryFiles: state.memoryFiles,
        gitInfo: state.gitInfo,
        model: state.model,
        provider: state.provider,
      });

      const spinner = new Spinner(step === 0 ? 'Thinking' : 'Continuing');
      spinner.start();

      let md = null;
      let startedText = false;
      let thinkingChars = 0;

      const result = await streamChat({
        provider: state.provider,
        apiKey,
        model: state.model,
        systemPrompt,
        messages: state.messages,
        tools: TOOL_DEFINITIONS,
        temperature: state.config.temperature,
        maxTokens: state.config.maxTokens,
        signal: abortCtrl.signal,
        onThinking: (chunk) => {
          thinkingChars += chunk.length;
          if (!startedText) {
            spinner.update('Reasoning', `${thinkingChars} chars`);
          }
        },
        onText: (chunk) => {
          if (!startedText) {
            startedText = true;
            spinner.stop();
            if (thinkingChars > 0 && state.config.showThinking) {
              console.log(paint(c.gray, `  💭 reasoned (${thinkingChars} chars)`));
            }
            md = new StreamMarkdown();
          }
          md.push(chunk);
        },
      }).catch((err) => {
        spinner.stop();
        throw err;
      });

      spinner.stop();
      if (md) {
        md.flush();
      } else if (thinkingChars > 0 && state.config.showThinking) {
        console.log(paint(c.gray, `  💭 reasoned (${thinkingChars} chars)`));
      }

      // Accumulate usage & cost
      if (result.usage) {
        state.usage.inputTokens += result.usage.inputTokens || 0;
        state.usage.outputTokens += result.usage.outputTokens || 0;
        const stepCost = estimateCost(state.meta, result.usage);
        if (stepCost != null) state.usage.costUsd += stepCost;
      }
      state.usage.turns += 1;

      // Save assistant turn preserving provider-specific metadata (Gemini thoughtSignature, Anthropic thinking blocks)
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
        if (result.usage) {
          const costTag = state.usage.costUsd > 0 ? ` · ~$${state.usage.costUsd.toFixed(4)}` : '';
          console.log(
            paint(
              c.gray,
              `  ⚡ ${formatTokens(result.usage.inputTokens)} in / ${formatTokens(result.usage.outputTokens)} out${costTag}`
            )
          );
        }
        break;
      }

      // Execute requested tool calls sequentially for deterministic permissions & clean UI
      for (const tc of result.toolCalls) {
        if (abortCtrl.signal.aborted) break;
        const summary = summarizeToolArgs(tc.name, tc.args);
        console.log(`${paint(c.brightCyan, '  ▸')} ${paint(c.bold + c.cyan, tc.name)} ${paint(c.gray, summary)}`);

        let allowed = true;
        if (needsPermission(tc.name, state.config.permissionMode, state.sessionAllowed)) {
          if (hooks.askPermission) {
            const decision = await hooks.askPermission(tc);
            if (decision === 'always') {
              state.sessionAllowed.add(tc.name);
              allowed = true;
            } else {
              allowed = decision === 'yes';
            }
          }
        }

        if (!allowed) {
          console.log(paint(c.yellow, `    ✕ denied by user`));
          state.messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: 'Tool execution denied by user.',
            isError: true,
          });
          continue;
        }

        const toolSpin = new Spinner(`Running ${tc.name}`);
        toolSpin.start();
        const res = await executeTool(tc.name, tc.args, { cwd: state.cwd, signal: abortCtrl.signal });
        toolSpin.stop();

        if (res.preview) {
          console.log(res.preview);
        }
        const firstLine = String(res.output || '').split('\n')[0].slice(0, 100);
        const badge = res.isError ? paint(c.red, '    ✕') : paint(c.green, '    ✓');
        console.log(`${badge} ${paint(c.dim, firstLine)}`);

        state.messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: res.output,
          isError: res.isError,
        });
      }
    }
  } catch (err) {
    if (err.name === 'AbortError' || abortCtrl.signal.aborted) {
      console.log(paint(c.yellow, '\n  [Aborted]'));
    } else {
      console.error(paint(c.red, `\n  ✕ Error: ${err.message}`));
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
  }
}

export async function compactConversation(state) {
  if (state.messages.length < 4) {
    return { compacted: false, reason: 'Conversation too short to compact.' };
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

  const spin = new Spinner('Compacting conversation');
  spin.start();
  try {
    const res = await streamChat({
      provider: state.provider,
      apiKey,
      model: state.model,
      systemPrompt: 'Summarize the coding session concisely: preserve user goals, modified files, key decisions, errors, and next steps.',
      messages: [{ role: 'user', content: `Compact this session transcript:\n\n${transcript}` }],
      tools: [],
      temperature: 0.1,
      maxTokens: 2048,
    });
    spin.stop();

    const beforeCount = state.messages.length;
    state.messages = [
      { role: 'user', content: `[Compacted Session Summary]\n${res.content}` },
      { role: 'assistant', content: 'Understood. I have the compacted context and am ready to continue.' },
      ...tail,
    ];
    return { compacted: true, beforeCount, afterCount: state.messages.length };
  } catch (err) {
    spin.stop();
    throw err;
  }
}
