const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_BASE_DELAY_MS = 400;
const DEFAULT_MAX_DELAY_MS = 15_000;

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 507, 508, 522, 524, 529]);
const PERMANENT_ERROR_RE = /invalid[_\s-]*(?:api[_\s-]*)?key|unauthori[sz]ed|authentication failed|forbidden|permission denied|invalid request|unsupported (?:parameter|model|operation)|model (?:id )?not found|context (?:length|window)|too many tokens|insufficient balance/i;
const TRANSIENT_ERROR_RE = /rate[\s_-]*limit|too many requests|throttl|overload(?:ed)?|temporar(?:y|ily) unavailable|try again(?: later)?|retry later|server busy|capacity (?:exceeded|temporarily)|resource[_\s-]*exhausted|service unavailable|upstream.{0,40}(?:timeout|error|busy)|deadline exceeded|timed? ?out|timeout|econnreset|econnrefused|eai_again|etimedout|socket hang up|fetch failed|network error|\b429\b|\b(?:500|502|503|504|507|508|509|52[0-4]|529)\b/i;

function collectText(value, out = [], depth = 0) {
  if (depth > 6 || out.length >= 40 || value == null) return out;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    out.push(String(value).slice(0, 1000));
  } else if (Array.isArray(value)) {
    for (const item of value) collectText(item, out, depth + 1);
  } else if (typeof value === 'object') {
    // API gateways use many error envelopes: error.message, detail, errors[].code,
    // metadata, and nested provider-specific response objects are all common.
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:message|msg|error|error_message|error_description|error_code|detail|details|description|type|code|status|status_code|statuscode|title|reason|errors|cause|innererror|inner_error|provider_error|upstream_error|response|metadata|payload|result|data|meta|body)$/i.test(key)) {
        collectText(child, out, depth + 1);
      }
    }
  }
  return out;
}

export function extractProviderErrorText(payload) {
  if (typeof payload === 'string') {
    const text = payload.trim();
    if (!text) return '';
    try {
      return collectText(JSON.parse(text)).join(' | ') || text.slice(0, 2000);
    } catch {
      return text.slice(0, 2000);
    }
  }
  return collectText(payload).join(' | ').slice(0, 4000);
}

export function formatProviderHttpError(label, status, payload, maxLength = 500) {
  const detail = extractProviderErrorText(payload) || String(payload || '').trim();
  return `${label} HTTP ${status}: ${detail.slice(0, maxLength)}`;
}

export function isRetryableProviderError(status, payload) {
  const statusCode = Number(status) || 0;
  if (RETRYABLE_STATUS.has(statusCode) || (statusCode >= 500 && statusCode <= 599 && statusCode !== 501 && statusCode !== 505)) {
    return true;
  }

  const text = extractProviderErrorText(payload);
  if (statusCode >= 400 && statusCode < 500 && ![408, 409, 425, 429].includes(statusCode)) {
    // A gateway can mislabel overload/rate-limit errors as 4xx; allow those
    // recognized transient cases through, but do not retry authentication or bad requests.
    if (PERMANENT_ERROR_RE.test(text)) return false;
    return TRANSIENT_ERROR_RE.test(text);
  }
  if (PERMANENT_ERROR_RE.test(text)) return false;
  return TRANSIENT_ERROR_RE.test(text);
}

export function getRetryDelayMs(attempt, headers, { baseDelayMs = DEFAULT_BASE_DELAY_MS, maxDelayMs = DEFAULT_MAX_DELAY_MS, random = Math.random } = {}) {
  const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const retryAfter = headers?.get?.('retry-after');
  let serverDelay = 0;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      serverDelay = Math.max(0, seconds * 1000);
    } else {
      const date = Date.parse(retryAfter);
      if (Number.isFinite(date)) serverDelay = Math.max(0, date - Date.now());
    }
  }
  const jittered = Math.round(exponential * (0.8 + random() * 0.4));
  return Math.min(maxDelayMs, Math.max(serverDelay, jittered));
}

export function sleepForRetry(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function isRetryableNetworkError(error) {
  if (!error || error.name === 'AbortError') return false;
  const fragments = [];
  let current = error;
  for (let depth = 0; current && depth < 5; depth++, current = current.cause) {
    fragments.push(current.message || current.code || '');
    if (current.code) fragments.push(current.code);
  }
  return TRANSIENT_ERROR_RE.test(fragments.join(' '));
}

/** Retry transient HTTP/API failures; return the final response so adapters can report its body. */
export async function fetchWithRetry(url, init = {}, options = {}) {
  const {
    label = 'Provider',
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
    maxDelayMs = DEFAULT_MAX_DELAY_MS,
    random = Math.random,
    sleep = sleepForRetry,
    onRetry,
  } = options;
  const attempts = Math.max(1, Number(maxAttempts) || DEFAULT_MAX_ATTEMPTS);
  const signal = init.signal;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (signal?.aborted || attempt >= attempts || !isRetryableNetworkError(error)) throw error;
      const delayMs = getRetryDelayMs(attempt, null, { baseDelayMs, maxDelayMs, random });
      onRetry?.({ label, attempt, delayMs, error: error.message || String(error) });
      await sleep(delayMs, signal);
      continue;
    }

    if (response.ok || attempt >= attempts) return response;

    const errorText = await response.clone().text().catch(() => '');
    if (!isRetryableProviderError(response.status, errorText)) return response;

    const delayMs = getRetryDelayMs(attempt, response.headers, { baseDelayMs, maxDelayMs, random });
    onRetry?.({ label, attempt, delayMs, status: response.status, error: extractProviderErrorText(errorText) });
    await sleep(delayMs, signal);
  }
  throw new Error(`${label}: retry loop ended unexpectedly`);
}
