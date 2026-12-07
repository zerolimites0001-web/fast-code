import { parseSSE } from './sse.js';
import { inlineSchemaRefs } from './schema.js';

// Native Anthropic Messages API streaming adapter (with thinking signature preservation).
export async function streamAnthropic({
  provider,
  apiKey,
  model,
  systemPrompt,
  messages,
  tools,
  temperature,
  maxTokens,
  thinkingConfig,
  signal,
  onText,
  onThinking,
}) {
  const apiMessages = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') {
      apiMessages.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (m._anthropicBlocks?.length) {
        apiMessages.push({ role: 'assistant', content: m._anthropicBlocks });
      } else {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls || []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args || {} });
        }
        apiMessages.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] });
      }
    } else if (m.role === 'tool') {
      // Group consecutive tool results into a single user message for Anthropic Messages API
      const blocks = [];
      while (i < messages.length && messages[i].role === 'tool') {
        const tm = messages[i];
        let resultContent = typeof tm.content === 'string' ? tm.content : JSON.stringify(tm.content);
        if (Array.isArray(tm.attachments) && tm.attachments.length > 0) {
          resultContent = [
            { type: 'text', text: resultContent },
            ...tm.attachments.map((att) => ({
              type: 'image',
              source: { type: 'base64', media_type: att.mimeType, data: att.data },
            })),
          ];
        }
        blocks.push({
          type: 'tool_result',
          tool_use_id: tm.toolCallId,
          content: resultContent,
          ...(tm.isError ? { is_error: true } : {}),
        });
        i++;
      }
      i--;
      apiMessages.push({ role: 'user', content: blocks });
    }
  }

  const anthropicTools = tools?.length
    ? tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: inlineSchemaRefs(t.parameters),
      }))
    : undefined;

  const thinkingEnabled = thinkingConfig?.kind === 'anthropic' && Number(thinkingConfig.budgetTokens) > 0;
  const budgetTokens = thinkingEnabled ? Number(thinkingConfig.budgetTokens) : 0;
  const effectiveMaxTokens = thinkingEnabled
    ? Math.max(maxTokens || 8192, budgetTokens + 2048)
    : maxTokens || 8192;

  const body = {
    model,
    max_tokens: effectiveMaxTokens,
    stream: true,
    messages: apiMessages,
    ...(systemPrompt ? { system: systemPrompt } : {}),
    ...(anthropicTools ? { tools: anthropicTools } : {}),
    ...(thinkingEnabled ? { thinking: { type: 'enabled', budget_tokens: budgetTokens } } : {}),
    ...(temperature != null && !thinkingEnabled ? { temperature } : {}),
  };

  const res = await fetch(`${provider.baseUrl}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      ...(provider.extraHeaders || {}),
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Anthropic HTTP ${res.status}: ${errTxt.slice(0, 400)}`);
  }

  let content = '';
  let thinking = '';
  const blocks = new Map();
  let inputTokens = 0;
  let outputTokens = 0;

  for await (const evt of parseSSE(res.body)) {
    let parsed;
    try {
      parsed = JSON.parse(evt.data);
    } catch {
      continue;
    }

    if (parsed.type === 'error') {
      throw new Error(parsed.error?.message || JSON.stringify(parsed.error));
    }

    if (parsed.type === 'message_start') {
      inputTokens = parsed.message?.usage?.input_tokens || 0;
    } else if (parsed.type === 'content_block_start') {
      const b = parsed.content_block;
      blocks.set(parsed.index, {
        type: b.type,
        id: b.id,
        name: b.name,
        text: b.text || '',
        thinking: b.thinking || '',
        signature: b.signature || '',
        rawInput: '',
      });
    } else if (parsed.type === 'content_block_delta') {
      const entry = blocks.get(parsed.index);
      if (!entry) continue;
      const d = parsed.delta;
      if (d.type === 'text_delta') {
        entry.text += d.text;
        content += d.text;
        onText?.(d.text);
      } else if (d.type === 'thinking_delta') {
        entry.thinking += d.thinking;
        thinking += d.thinking;
        onThinking?.(d.thinking);
      } else if (d.type === 'signature_delta') {
        entry.signature += d.signature;
      } else if (d.type === 'input_json_delta') {
        entry.rawInput += d.partial_json;
      }
    } else if (parsed.type === 'message_delta') {
      outputTokens = parsed.usage?.output_tokens || outputTokens;
    }
  }

  const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const anthropicBlocks = [];
  const toolCalls = [];

  for (const b of ordered) {
    if (b.type === 'thinking') {
      anthropicBlocks.push({
        type: 'thinking',
        thinking: b.thinking,
        ...(b.signature ? { signature: b.signature } : {}),
      });
    } else if (b.type === 'text') {
      anthropicBlocks.push({ type: 'text', text: b.text });
    } else if (b.type === 'tool_use') {
      let input = {};
      if (b.rawInput) {
        try {
          input = JSON.parse(b.rawInput);
        } catch {
          input = { _raw: b.rawInput };
        }
      }
      anthropicBlocks.push({ type: 'tool_use', id: b.id, name: b.name, input });
      toolCalls.push({ id: b.id, name: b.name, args: input });
    }
  }

  return {
    content,
    thinking,
    toolCalls,
    _anthropicBlocks: anthropicBlocks,
    usage: { inputTokens, outputTokens },
  };
}
