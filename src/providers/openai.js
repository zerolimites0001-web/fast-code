import { parseSSE } from './sse.js';
import { inlineSchemaRefs } from './schema.js';
import {
  extractProviderErrorText,
  fetchWithRetry,
  formatProviderHttpError,
  getRetryDelayMs,
  isRetryableProviderError,
  sleepForRetry,
} from './retry.js';

// Parse tool arguments safely, even if a streaming provider emitted concatenated/duplicated JSON objects.
function safeParseToolArgs(rawArgs) {
  const trimmed = String(rawArgs || '').trim();
  if (!trimmed) return { ok: true, args: {} };
  try {
    return { ok: true, args: JSON.parse(trimmed) };
  } catch {
    // Recover first valid JSON object if provider duplicated `{"a":1}{"a":1}`
    if (trimmed.startsWith('{')) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (esc) {
          esc = false;
          continue;
        }
        if (ch === '\\' && inStr) {
          esc = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (!inStr) {
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              try {
                return { ok: true, args: JSON.parse(trimmed.slice(0, i + 1)) };
              } catch {
                break;
              }
            }
          }
        }
      }
    }
    return { ok: false, args: { _raw: trimmed } };
  }
}

export async function streamOpenAI(opts) {
  return streamOpenAIRequest(opts, 0);
}

async function streamOpenAIRequest(opts, retryAttempt) {
  const {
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
  } = opts;
  const apiMessages = [];
  if (systemPrompt) {
    apiMessages.push({ role: 'system', content: systemPrompt });
  }

  for (const m of messages) {
    if (m.role === 'user') {
      const content = Array.isArray(m.attachments) && m.attachments.length
        ? [
            { type: 'text', text: String(m.content || '') },
            ...m.attachments.map((att) => ({
              type: 'image_url',
              image_url: { url: `data:${att.mimeType};base64,${att.data}` },
            })),
          ]
        : m.content;
      apiMessages.push({ role: 'user', content });
    } else if (m.role === 'assistant') {
      const msg = { role: 'assistant', content: m.content || null };
      if (m.thinking && (provider.id === 'deepseek' || /reasoner/i.test(model))) {
        msg.reasoning_content = m.thinking;
      }
      if (m.toolCalls?.length) {
        msg.tool_calls = m.toolCalls.map((tc) => {
          const item = {
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args || {}),
            },
          };
          if (tc.extraContent) item.extra_content = tc.extraContent;
          return item;
        });
      }
      apiMessages.push(msg);
    } else if (m.role === 'tool') {
      apiMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      });
      // Carry multimodal image attachments in a follow-up user part so vision models can inspect read_image/read_gif
      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        apiMessages.push({
          role: 'user',
          content: [
            { type: 'text', text: `[Visual attachment from ${m.toolName || 'tool'}]` },
            ...m.attachments.map((att) => ({
              type: 'image_url',
              image_url: { url: `data:${att.mimeType};base64,${att.data}` },
            })),
          ],
        });
      }
    }
  }

  const openaiTools = tools?.length
    ? tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: inlineSchemaRefs(t.parameters),
        },
      }))
    : undefined;

  const headers = {
    'Content-Type': 'application/json',
    ...(provider.extraHeaders || {}),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const reasoningEffort = thinkingConfig?.kind === 'effort' || thinkingConfig?.kind === 'openrouter' ? thinkingConfig.effort : null;
  const reasoningBody = reasoningEffort
    ? provider.id === 'openrouter'
      ? { reasoning: { effort: reasoningEffort } }
      : { reasoning_effort: reasoningEffort }
    : {};
  const nimBody =
    thinkingConfig?.kind === 'nim'
      ? {
          ...(thinkingConfig.chatTemplateKwargs
            ? { chat_template_kwargs: thinkingConfig.chatTemplateKwargs }
            : {}),
          ...(thinkingConfig.reasoningEffort
            ? { reasoning_effort: thinkingConfig.reasoningEffort }
            : {}),
        }
      : {};

  const baseBody = {
    model,
    messages: apiMessages,
    stream: true,
    ...(openaiTools ? { tools: openaiTools, tool_choice: 'auto' } : {}),
    ...(temperature != null ? { temperature } : {}),
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...reasoningBody,
    ...nimBody,
  };

  const url = `${provider.baseUrl}/chat/completions`;
  let res = await fetchWithRetry(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...baseBody, stream_options: { include_usage: true } }),
    signal,
  }, { label: provider.label });

  if (!res.ok && res.status === 400) {
    const errTxt = await res.text().catch(() => '');
    if (/stream_options|temperature|reasoning|chat_template_kwargs/i.test(errTxt)) {
      const retryBody = { ...baseBody };
      if (/temperature/i.test(errTxt)) delete retryBody.temperature;
      if (/reasoning|chat_template_kwargs/i.test(errTxt)) {
        delete retryBody.reasoning_effort;
        delete retryBody.reasoning;
        delete retryBody.chat_template_kwargs;
      }
      res = await fetchWithRetry(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(retryBody),
        signal,
      }, { label: provider.label });
    } else {
      throw new Error(formatProviderHttpError(provider.label, 400, errTxt, 400));
    }
  }

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(formatProviderHttpError(provider.label, res.status, errTxt, 400));
  }

  let content = '';
  let thinking = '';
  const toolBuckets = [];
  const indexToBucket = new Map();
  let usage = null;

  for await (const evt of parseSSE(res.body)) {
    if (evt.data === '[DONE]') break;
    let parsed;
    try {
      parsed = JSON.parse(evt.data);
    } catch {
      continue;
    }

    if (parsed.error) {
      if (
        retryAttempt < 3 &&
        !content &&
        !thinking &&
        toolBuckets.length === 0 &&
        isRetryableProviderError(null, parsed.error)
      ) {
        await sleepForRetry(getRetryDelayMs(retryAttempt + 1), signal);
        return streamOpenAIRequest(opts, retryAttempt + 1);
      }
      throw new Error(extractProviderErrorText(parsed.error) || JSON.stringify(parsed.error));
    }

    if (parsed.usage) {
      usage = {
        inputTokens: parsed.usage.prompt_tokens || 0,
        outputTokens: parsed.usage.completion_tokens || 0,
      };
    }

    const choice = parsed.choices?.[0];
    if (!choice) continue;
    const isFullMessage = Boolean(!choice.delta && choice.message);
    const delta = choice.delta || choice.message || {};

    const reasonChunk = delta.reasoning_content || delta.reasoning;
    if (reasonChunk) {
      thinking += reasonChunk;
      onThinking?.(reasonChunk);
    }

    if (delta.content) {
      content += delta.content;
      onText?.(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let entry = indexToBucket.get(idx);

        // If the server sends a brand-new tool_call id on the same index, open a new bucket instead of corrupting!
        if (entry && tc.id && entry.serverId && tc.id !== entry.serverId) {
          entry = null;
        }

        if (!entry) {
          entry = {
            id: tc.id || `call_${toolBuckets.length}_${Date.now()}`,
            serverId: tc.id || null,
            name: '',
            rawArgs: '',
            extraContent: tc.extra_content || null,
          };
          toolBuckets.push(entry);
          indexToBucket.set(idx, entry);
        }

        if (tc.id && !entry.serverId) {
          entry.id = tc.id;
          entry.serverId = tc.id;
        }

        if (tc.function?.name) {
          if (isFullMessage || !entry.name) {
            entry.name = tc.function.name;
          } else if (tc.function.name !== entry.name && !entry.name.endsWith(tc.function.name)) {
            // Only append genuine partial chunks (never duplicate a repeated full name like "bash" + "bash")
            entry.name += tc.function.name;
          }
        }

        if (tc.function?.arguments != null) {
          if (isFullMessage) {
            entry.rawArgs = tc.function.arguments;
          } else {
            entry.rawArgs += tc.function.arguments;
          }
        }

        if (tc.extra_content) entry.extraContent = tc.extra_content;
      }
    }
  }

  const toolCalls = toolBuckets.map((entry) => {
    const parsedArgs = safeParseToolArgs(entry.rawArgs);
    return {
      id: entry.id,
      name: entry.name,
      args: parsedArgs.args,
      parseError: !parsedArgs.ok,
      ...(entry.extraContent ? { extraContent: entry.extraContent } : {}),
    };
  });

  return { content, thinking, toolCalls, usage };
}
