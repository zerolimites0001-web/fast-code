import { c, paint, termWidth } from './ansi.js';

// Streaming line-buffered ANSI markdown renderer with zero external dependencies.
export class StreamMarkdown {
  constructor(writeFn = (s) => process.stdout.write(s)) {
    this.write = writeFn;
    this.buffer = '';
    this.inCode = false;
    this.codeLang = '';
  }

  push(chunk) {
    if (!chunk) return;
    this.buffer += chunk;
    let nl;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      this.emitLine(line);
    }
  }

  flush() {
    if (this.buffer.length > 0) {
      this.emitLine(this.buffer);
      this.buffer = '';
    }
    if (this.inCode) {
      this.inCode = false;
      this.write(paint(c.gray, '  ╰──\n'));
    }
  }

  emitLine(line) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('```')) {
      if (!this.inCode) {
        this.inCode = true;
        this.codeLang = trimmed.slice(3).trim();
        const label = this.codeLang ? ` ${this.codeLang} ` : '';
        const bar = '─'.repeat(Math.max(6, Math.min(48, termWidth() - 12 - label.length)));
        this.write(paint(c.gray, `  ╭─`) + paint(c.cyan, label) + paint(c.gray, `${bar}\n`));
      } else {
        this.inCode = false;
        this.codeLang = '';
        this.write(paint(c.gray, `  ╰${'─'.repeat(16)}\n`));
      }
      return;
    }

    if (this.inCode) {
      this.write(`${paint(c.gray, '  │ ')}${paint(c.brightGreen, line)}\n`);
      return;
    }

    this.write(formatMarkdownLine(line) + '\n');
  }
}

export function formatMarkdownLine(line) {
  if (/^#{1,3}\s+/.test(line)) {
    const m = line.match(/^(#{1,3})\s+(.*)$/);
    const level = m[1].length;
    const col = level === 1 ? c.bold + c.brightCyan : level === 2 ? c.bold + c.cyan : c.bold + c.white;
    return paint(col, formatInline(m[2]));
  }
  if (/^---+$/.test(line.trim())) {
    return paint(c.gray, '─'.repeat(Math.min(60, termWidth() - 4)));
  }
  if (/^\s*>\s?/.test(line)) {
    return paint(c.gray, '│ ') + paint(c.italic + c.dim, formatInline(line.replace(/^\s*>\s?/, '')));
  }
  if (/^\s*[-*]\s+/.test(line)) {
    const m = line.match(/^(\s*)[-*]\s+(.*)$/);
    return `${m[1]}${paint(c.cyan, '•')} ${formatInline(m[2])}`;
  }
  if (/^\s*\d+\.\s+/.test(line)) {
    const m = line.match(/^(\s*\d+\.)\s+(.*)$/);
    return `${paint(c.cyan, m[1])} ${formatInline(m[2])}`;
  }
  return formatInline(line);
}

function formatInline(text) {
  // Split by inline code spans first so markdown inside backticks isn't mangled.
  const parts = text.split(/(`[^`]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) {
        return paint(c.brightYellow, part.slice(1, -1));
      }
      return part
        .replace(/\*\*([^*]+)\*\*/g, (_, g) => paint(c.bold + c.white, g))
        .replace(/__([^_]+)__/g, (_, g) => paint(c.bold + c.white, g))
        .replace(/\*([^*]+)\*/g, (_, g) => paint(c.italic, g))
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => `${paint(c.underline + c.cyan, label)} ${paint(c.gray, `(${url})`)}`);
    })
    .join('');
}
