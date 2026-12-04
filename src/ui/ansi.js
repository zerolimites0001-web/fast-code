// Zero-dependency ANSI helpers, custom ASCII art, animations, and diff rendering.

const isTTY = Boolean(process.stdout.isTTY);
const noColor = Boolean(process.env.NO_COLOR) || (!isTTY && !process.env.FORCE_COLOR);

const esc = (code) => (noColor ? '' : `\x1b[${code}m`);

export const c = {
  reset: esc('0'),
  bold: esc('1'),
  dim: esc('2'),
  italic: esc('3'),
  underline: esc('4'),
  red: esc('31'),
  green: esc('32'),
  yellow: esc('33'),
  blue: esc('34'),
  magenta: esc('35'),
  cyan: esc('36'),
  white: esc('37'),
  gray: esc('90'),
  brightRed: esc('91'),
  brightGreen: esc('92'),
  brightYellow: esc('93'),
  brightBlue: esc('94'),
  brightMagenta: esc('95'),
  brightCyan: esc('96'),
  bgDark: esc('48;5;235'),
  orange: noColor ? '' : '\x1b[38;5;208m',
  teal: noColor ? '' : '\x1b[38;5;43m',
  violet: noColor ? '' : '\x1b[38;5;141m',
};

export const paint = (color, text) => (noColor ? text : `${color}${text}${c.reset}`);

export function termWidth() {
  return process.stdout.columns || 88;
}

export function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

// Custom geometric lightning-terminal ASCII mascot
export const ASCII_LOGO = [
  '   ╭───────────╮',
  '   │  ⚡ ▀▄▀   │',
  '   │   ▄▀▄  ▸_ │',
  '   ╰─────┬─────╯',
];

export const COMPACT_ICON = '⚡▸_';

export function printBanner({ provider, model, meta, cwd, memoryFiles, startupMs }) {
  const w = Math.min(termWidth(), 92);
  const line = '─'.repeat(Math.max(20, w - 2));

  const ctxStr = meta?.contextLength ? formatTokens(meta.contextLength) : '?';
  const maxOutStr = meta?.maxOutputTokens ? formatTokens(meta.maxOutputTokens) : '?';
  const priceStr = meta?.pricing
    ? `$${formatPrice(meta.pricing.prompt * 1e6)}/$${formatPrice(meta.pricing.completion * 1e6)} /1M`
    : 'pricing n/a';

  const infoLines = [
    `${paint(c.bold + c.brightCyan, 'FAST-CODE')} ${paint(c.gray, 'v0.1.0')} ${paint(c.dim, `· boot ${startupMs}ms · pure JS`)}`,
    `${paint(c.gray, 'provider:')} ${paint(c.orange + c.bold, provider.label)}  ${paint(c.gray, 'model:')} ${paint(c.brightGreen, model)}`,
    `${paint(c.gray, 'meta:')} ctx ${paint(c.white, ctxStr)} · maxOut ${paint(c.white, maxOutStr)} · ${paint(c.dim, priceStr)}`,
    `${paint(c.gray, 'cwd:')} ${paint(c.cyan, shortenHome(cwd))}${memoryFiles.length ? paint(c.gray, ` · mem: ${memoryFiles.map((m) => m.name).join(', ')}`) : ''}`,
  ];

  console.log('');
  for (let i = 0; i < ASCII_LOGO.length; i++) {
    const art = paint(i === 1 ? c.brightCyan : i === 2 ? c.violet : c.cyan, ASCII_LOGO[i]);
    const info = infoLines[i] || '';
    console.log(`${art}   ${info}`);
  }
  console.log(paint(c.gray, `╭${line}╮`));
  console.log(
    `${paint(c.gray, '│')} ${paint(c.dim, '/help')} ${paint(c.gray, '·')} ${paint(c.dim, '/model')} ${paint(c.gray, '·')} ${paint(c.dim, '/provider')} ${paint(c.gray, '·')} ${paint(c.dim, '/meta')} ${paint(c.gray, '·')} ${paint(c.dim, '/compact')} ${paint(c.gray, '·')} ${paint(c.dim, '/permissions')} ${paint(c.gray, '·')} ${paint(c.dim, 'Ctrl+C abort')}`
  );
  console.log(paint(c.gray, `╰${line}╯\n`));
}

// Smooth startup pulse animation (only on interactive TTY, ultra-short ~180ms)
export async function playStartupAnimation() {
  if (!isTTY || noColor) return;
  const frames = ['⚡·  ', '⚡·· ', '⚡···', '⚡▸_ '];
  for (const frame of frames) {
    process.stdout.write(`\r${paint(c.brightCyan + c.bold, frame)} ${paint(c.dim, 'initializing fast-code...')}`);
    await new Promise((r) => setTimeout(r, 38));
  }
  process.stdout.write('\r\x1b[K');
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const PULSE_COLORS = [c.brightCyan, c.cyan, c.violet, c.brightMagenta, c.violet, c.cyan];

export class Spinner {
  constructor(label = 'Thinking') {
    this.label = label;
    this.sublabel = '';
    this.tick = 0;
    this.timer = null;
    this.startAt = Date.now();
    this.active = false;
  }

  start(label) {
    if (label) this.label = label;
    if (this.active) return;
    this.active = true;
    this.startAt = Date.now();
    if (!isTTY) {
      return;
    }
    this.render();
    this.timer = setInterval(() => this.render(), 70);
  }

  update(label, sublabel = '') {
    if (label) this.label = label;
    this.sublabel = sublabel;
    if (this.active && isTTY) this.render();
  }

  render() {
    if (!this.active || !isTTY) return;
    const frame = SPINNER_FRAMES[this.tick % SPINNER_FRAMES.length];
    const col = PULSE_COLORS[Math.floor(this.tick / 2) % PULSE_COLORS.length];
    const elapsed = ((Date.now() - this.startAt) / 1000).toFixed(1);
    const sub = this.sublabel ? ` ${paint(c.dim, this.sublabel)}` : '';
    const line = `${paint(col + c.bold, frame)} ${paint(c.white, this.label)}${sub} ${paint(c.gray, `(${elapsed}s)`)}`;
    process.stdout.write(`\r\x1b[K${line}`);
    this.tick++;
  }

  stop(finalText = '') {
    if (!this.active) return;
    this.active = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (isTTY) {
      process.stdout.write('\r\x1b[K');
    }
    if (finalText) {
      console.log(finalText);
    }
  }
}

export function renderDiff(filePath, beforeText, afterText, maxLines = 40) {
  const before = beforeText.split('\n');
  const after = afterText.split('\n');
  const out = [];
  out.push(paint(c.bold + c.cyan, `── diff ${filePath} ──`));

  // Fast LCS-free line window diff for crisp previews
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) {
    start++;
  }
  let endB = before.length - 1;
  let endA = after.length - 1;
  while (endB >= start && endA >= start && before[endB] === after[endA]) {
    endB--;
    endA--;
  }

  const ctxBefore = Math.max(0, start - 2);
  for (let i = ctxBefore; i < start; i++) {
    out.push(paint(c.gray, `  ${String(i + 1).padStart(4)} │ ${before[i]}`));
  }

  let shown = 0;
  for (let i = start; i <= endB; i++) {
    if (shown++ >= maxLines) {
      out.push(paint(c.yellow, `  ... (${endB - i + 1} removed lines omitted)`));
      break;
    }
    out.push(paint(c.red, `- ${String(i + 1).padStart(4)} │ ${before[i]}`));
  }
  shown = 0;
  for (let i = start; i <= endA; i++) {
    if (shown++ >= maxLines) {
      out.push(paint(c.yellow, `  ... (${endA - i + 1} added lines omitted)`));
      break;
    }
    out.push(paint(c.green, `+ ${String(i + 1).padStart(4)} │ ${after[i]}`));
  }

  const ctxAfterEnd = Math.min(after.length - 1, endA + 2);
  for (let i = endA + 1; i <= ctxAfterEnd; i++) {
    out.push(paint(c.gray, `  ${String(i + 1).padStart(4)} │ ${after[i]}`));
  }

  return out.join('\n');
}

export function formatTokens(n) {
  if (n == null || Number.isNaN(n)) return '?';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

export function formatPrice(perMillion) {
  if (perMillion == null || Number.isNaN(perMillion)) return '?';
  if (perMillion === 0) return '0';
  if (perMillion < 0.01) return perMillion.toFixed(4);
  if (perMillion < 1) return perMillion.toFixed(3);
  return perMillion.toFixed(2);
}

export function shortenHome(p) {
  const home = process.env.HOME || '';
  if (home && p.startsWith(home)) return '~' + p.slice(home.length);
  return p;
}
