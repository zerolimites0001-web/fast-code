// Pure-JS line-level markdown formatter returning styled terminal lines (no stdout side effects).
import { c, paint } from '../tui/theme.js';
import { wrapText } from './format.js';

export function renderMarkdownLines(text, maxWidth = 80) {
  const width = Math.max(24, maxWidth);
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';

  for (const line of rawLines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('```')) {
      if (!inCode) {
        inCode = true;
        codeLang = trimmed.slice(3).trim();
        const tag = codeLang ? ` ${codeLang} ` : '';
        const barLen = Math.max(4, Math.min(width - 4 - tag.length, 44));
        out.push(paint(c.border, '  ╭─') + paint(c.accent, tag) + paint(c.border, '─'.repeat(barLen)));
      } else {
        inCode = false;
        codeLang = '';
        out.push(paint(c.border, `  ╰${'─'.repeat(Math.min(24, width - 4))}`));
      }
      continue;
    }

    if (inCode) {
      for (const wrapped of wrapText(line, width - 6)) {
        out.push(`${paint(c.border, '  │ ')}${paint(c.code, wrapped)}`);
      }
      continue;
    }

    if (/^#{1,3}\s+/.test(line)) {
      const m = line.match(/^(#{1,3})\s+(.*)$/);
      const level = m[1].length;
      const style = level === 1 ? c.bold + c.accentBright : level === 2 ? c.bold + c.accent : c.bold + c.text;
      for (const w of wrapText(m[2], width)) {
        out.push(paint(style, formatInlinePlainAware(w)));
      }
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      out.push(paint(c.border, '─'.repeat(Math.min(width, 64))));
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const body = line.replace(/^\s*>\s?/, '');
      for (const w of wrapText(body, width - 3)) {
        out.push(paint(c.border, '│ ') + paint(c.italic + c.muted, formatInlinePlainAware(w)));
      }
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const m = line.match(/^(\s*)[-*]\s+(.*)$/);
      const indent = m[1];
      const wrapped = wrapText(m[2], width - indent.length - 3);
      wrapped.forEach((w, idx) => {
        const prefix = idx === 0 ? `${indent}${paint(c.accent, '•')} ` : `${indent}  `;
        out.push(prefix + formatInlinePlainAware(w));
      });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const m = line.match(/^(\s*\d+\.)\s+(.*)$/);
      const wrapped = wrapText(m[2], width - m[1].length - 2);
      wrapped.forEach((w, idx) => {
        const prefix = idx === 0 ? `${paint(c.accent, m[1])} ` : ' '.repeat(m[1].length + 1);
        out.push(prefix + formatInlinePlainAware(w));
      });
      continue;
    }

    for (const w of wrapText(line, width)) {
      out.push(formatInlinePlainAware(w));
    }
  }

  if (inCode) {
    out.push(paint(c.border, `  ╰${'─'.repeat(16)}`));
  }

  return out;
}

function formatInlinePlainAware(text) {
  const parts = text.split(/(`[^`]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        return paint(c.inlineCode, part.slice(1, -1));
      }
      return part
        .replace(/\*\*([^*]+)\*\*/g, (_, g) => paint(c.bold + c.text, g))
        .replace(/__([^_]+)__/g, (_, g) => paint(c.bold + c.text, g))
        .replace(/\*([^*]+)\*/g, (_, g) => paint(c.italic, g))
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => `${paint(c.underline + c.accent, label)} ${paint(c.muted, `(${url})`)}`);
    })
    .join('');
}
