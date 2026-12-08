import { parseSSE } from './sse.js';
import { sanitizeSchemaForGemini } from './schema.js';
import {
  extractProviderErrorText,
  fetchWithRetry,
  formatProviderHttpError,
  getRetryDelayMs,
  isRetryableProviderError,
  sleepForRetry,
} from './retry.js';

// Native Google Gemini REST API streaming adapter.
// Preserves `thoughtSignature` across turns (required by Gemini 2.5 / 3 / 4 thinking models for tool calls).

export async function streamGoogle(opts) {
  return streamGoogleRequest(opts, 0);
}

async function streamGoogleRequest(opts, retryAttempt) {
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
  const contents = [];

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') {
      const parts = [{ text: String(m.content || '') }];
      if (Array.isArray(m.attachments)) {
        for (const att of m.attachments) parts.push({ inlineData: { mimeType: att.mimeType, data: att.data } });
      }
      contents.push({ role: 'user', parts });
    } else if (m.role === 'assistant') {
      if (m._geminiParts?.length) {
        // Replay exact raw Gemini parts including thoughtSignature on functionCall / thought / text parts.
        contents.push({ role: 'model', parts: m._geminiParts });
      } else {
        // Cross-provider migration fallback: rebuild parts and attach skip_thought_signature_validator
        // if toolCalls came from a non-Google provider without a thoughtSignature.
        const parts = [];
        if (m.content) parts.push({ text: m.content });
        (m.toolCalls || []).forEach((tc, idx) => {
          const part = {
            functionCall: {
              name: tc.name,
              args: tc.args || {},
            },
          };
          if (tc.thoughtSignature) {
            part.thoughtSignature = tc.thoughtSignature;
          } else if (idx === 0) {
            part.thoughtSignature = 'skip_thought_signature_validator';
          }
          parts.push(part);
        });
        contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
      }
    } else if (m.role === 'tool') {
      // Gemini requires all functionResponse parts for parallel functionCalls in ONE turn.
      const parts = [];
      while (i < messages.length && messages[i].role === 'tool') {
        const tm = messages[i];
        parts.push({
          functionResponse: {
            name: tm.toolName || 'tool',
            response: {
              result: typeof tm.content === 'string' ? tm.content : JSON.stringify(tm.content),
            },
          },
        });
        if (Array.isArray(tm.attachments)) {
          for (const att of tm.attachments) {
            parts.push({ inlineData: { mimeType: att.mimeType, data: att.data } });
          }
        }
        i++;
      }
      i--;
      contents.push({ role: 'user', parts });
    }
  }

  const body = {
    contents,
    ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
    ...(tools?.length
      ? {
          tools: [
            {
              functionDeclarations: tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: sanitizeSchemaForGemini(t.parameters),
              })),
            },
          ],
        }
      : {}),
    generationConfig: {
      ...(temperature != null ? { temperature } : {}),
      ...(maxTokens ? { maxOutputTokens: maxTokens } : {}),
      ...(thinkingConfig?.kind === 'google' && thinkingConfig.thinkingBudget != null
        ? {
            thinkingConfig: {
              thinkingBudget: Number(thinkingConfig.thinkingBudget),
              includeThoughts: Number(thinkingConfig.thinkingBudget) !== 0,
            },
          }
        : {}),
    },
  };

  const modelPath = model.startsWith('models/') ? model : `models/${model}`;
  const url = `${provider.baseUrl}/${modelPath}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const res = await fetchWithRetry(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(provider.extraHeaders || {}),
    },
    body: JSON.stringify(body),
    signal,
  }, { label: provider.label || 'Google Gemini' });

  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(formatProviderHttpError(provider.label || 'Google Gemini', res.status, errTxt, 500));
  }

  let content = '';
  let thinking = '';
  const rawParts = [];
  const toolCalls = [];
  let usage = null;
  let fcCounter = 0;

  for await (const evt of parseSSE(res.body)) {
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
        rawParts.length === 0 &&
        toolCalls.length === 0 &&
        isRetryableProviderError(null, parsed.error)
      ) {
        await sleepForRetry(getRetryDelayMs(retryAttempt + 1), signal);
        return streamGoogleRequest(opts, retryAttempt + 1);
      }
      throw new Error(extractProviderErrorText(parsed.error) || JSON.stringify(parsed.error));
    }

    if (parsed.usageMetadata) {
      usage = {
        inputTokens: parsed.usageMetadata.promptTokenCount || 0,
        outputTokens:
          (parsed.usageMetadata.candidatesTokenCount || 0) +
          (parsed.usageMetadata.thoughtsTokenCount || 0),
      };
    }

    const parts = parsed.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) continue;

    for (const part of parts) {
      const sig = part.thoughtSignature || part.thought_signature || null;

      if (part.thought === true) {
        const chunk = part.text || '';
        if (chunk) {
          thinking += chunk;
          onThinking?.(chunk);
        }
        const prev = rawParts[rawParts.length - 1];
        if (prev && prev.thought === true && !sig) {
          prev.text = (prev.text || '') + chunk;
        } else {
          rawParts.push({
            thought: true,
            text: chunk,
            ...(sig ? { thoughtSignature: sig } : {}),
          });
        }
        continue;
      }

      if (part.functionCall) {
        const fcId = `gemini_fc_${Date.now()}_${fcCounter++}`;
        const fcPart = {
          functionCall: part.functionCall,
          ...(sig ? { thoughtSignature: sig } : {}),
        };
        rawParts.push(fcPart);
        toolCalls.push({
          id: fcId,
          name: part.functionCall.name,
          args: part.functionCall.args || {},
          ...(sig ? { thoughtSignature: sig } : {}),
        });
        continue;
      }

      if (part.text != null) {
        content += part.text;
        onText?.(part.text);
        const prev = rawParts[rawParts.length - 1];
        if (prev && prev.text != null && !prev.thought && !sig && !prev.thoughtSignature) {
          prev.text += part.text;
        } else {
          rawParts.push({
            text: part.text,
            ...(sig ? { thoughtSignature: sig } : {}),
          });
        }
        continue;
      }

      // Preserve any standalone thoughtSignature / metadata part verbatim
      if (sig) {
        rawParts.push({ thoughtSignature: sig });
      }
    }
  }

  return {
    content,
    thinking,
    toolCalls,
    _geminiParts: rawParts,
    usage,
  };
}
