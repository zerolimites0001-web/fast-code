// Pure-JS ANSI-safe string measurement, truncation, wrapping, and formatting.

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;

export function terminalLink(label, url) {
  const safeUrl = String(url || '').replace(/[\x00-\x1f\x7f]/g, '');
  return `\x1b]8;;${safeUrl}\x1b\\${label}\x1b]8;;\x1b\\`;
}

export function stripAnsi(str) {
  return String(str || '').replace(ANSI_RE, '');
}

// Fast visual column width for terminal cells (handles common wide symbols/emojis).
export function visibleLength(str) {
  const plain = stripAnsi(str);
  let len = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x1f300 && cp <= 0x1faff)
    ) {
      len += 2;
    } else {
      len += 1;
    }
  }
  return len;
}

export function padRightAnsi(str, width) {
  const vis = visibleLength(str);
  if (vis >= width) return truncateAnsi(str, width);
  return str + ' '.repeat(width - vis);
}

export function truncateAnsi(str, maxWidth) {
  if (maxWidth <= 0) return '';
  if (visibleLength(str) <= maxWidth) return str;
  let out = '';
  let vis = 0;
  let i = 0;
  let hasAnsi = false;
  while (i < str.length) {
    if (str[i] === '\x1b' && str[i + 1] === '[') {
      const end = str.indexOf('m', i);
      if (end !== -1) {
        out += str.slice(i, end + 1);
        hasAnsi = true;
        i = end + 1;
        continue;
      }
    }
    const cp = str.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const w = cp >= 0x1f300 && cp <= 0x1faff ? 2 : 1;
    if (vis + w > Math.max(1, maxWidth - 1)) break;
    out += ch;
    vis += w;
    i += ch.length;
  }
  return out + (hasAnsi ? '\x1b[0m' : '') + '…';
}

export function wrapText(text, maxWidth) {
  const width = Math.max(12, maxWidth);
  const rawLines = String(text || '').split('\n');
  const out = [];
  for (const line of rawLines) {
    if (visibleLength(line) <= width) {
      out.push(line);
      continue;
    }
    // Preserve ANSI-free wrapping cleanly by words, falling back to hard split for long tokens
    const words = line.split(/(\s+)/);
    let current = '';
    for (const tok of words) {
      if (!tok) continue;
      if (visibleLength(current + tok) <= width) {
        current += tok;
      } else if (visibleLength(tok) > width) {
        if (current) {
          out.push(current.trimEnd());
          current = '';
        }
        let chunk = '';
        for (const ch of tok) {
          if (visibleLength(chunk + ch) > width) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        out.push(current.trimEnd());
        current = tok.trimStart();
      }
    }
    if (current) out.push(current);
  }
  return out.length ? out : [''];
}

export function formatTokens(n) {
  if (n == null || Number.isNaN(n)) return '?';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

export function formatPrice(perMillion) {
  if (perMillion == null || Number.isNaN(perMillion)) return '?';
  if (perMillion === 0) return 'free';
  if (perMillion < 0.01) return `$${perMillion.toFixed(4)}`;
  if (perMillion < 1) return `$${perMillion.toFixed(3)}`;
  return `$${perMillion.toFixed(2)}`;
}

export function formatModelPricing(pricing, suffix = '') {
  if (!pricing) return '';
  const inP = pricing.inputPer1M ?? (pricing.prompt != null ? pricing.prompt * 1_000_000 : null);
  const outP = pricing.outputPer1M ?? (pricing.completion != null ? pricing.completion * 1_000_000 : null);
  if (inP == null && outP == null) return '';
  return `${formatPrice(inP)}/${formatPrice(outP)}${suffix}`;
}

export function formatRelativeTime(ts) {
  if (!ts) return '';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

export function shortenHome(p) {
  const home = process.env.HOME || '';
  if (home && p.startsWith(home)) return '~' + p.slice(home.length);
  return p;
}
