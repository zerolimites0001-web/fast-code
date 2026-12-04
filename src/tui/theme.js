// Custom sleek palette & geometric FAST-CODE ASCII/Unicode logo.

const isTTY = Boolean(process.stdout.isTTY);
const noColor = Boolean(process.env.NO_COLOR) || (!isTTY && !process.env.FORCE_COLOR);

const fg = (n) => (noColor ? '' : `\x1b[38;5;${n}m`);
const bg = (n) => (noColor ? '' : `\x1b[48;5;${n}m`);
const esc = (s) => (noColor ? '' : `\x1b[${s}m`);

export const c = {
  reset: esc('0'),
  bold: esc('1'),
  dim: esc('2'),
  italic: esc('3'),
  underline: esc('4'),
  inverse: esc('7'),

  text: fg(252),
  bright: fg(255),
  muted: fg(244),
  subtle: fg(239),
  border: fg(240),
  borderActive: fg(209),

  brand: fg(209),
  brandBright: fg(216),
  accent: fg(81),
  accentBright: fg(117),
  violet: fg(141),

  ok: fg(114),
  warn: fg(221),
  err: fg(203),

  code: fg(151),
  inlineCode: fg(222),

  surface: bg(235),
  surfaceAlt: bg(236),
  selBg: bg(238),
  userBg: bg(236),
};

export function paint(color, text) {
  if (noColor || !color) return String(text);
  return `${color}${text}${c.reset}`;
}

// Custom original FAST-CODE geometric emblem + wordmark
export const MASCOT_ART = [
  '  ██████╗ █████╗ ███████╗████████╗',
  '  ██╔═══╝██╔══██╗██╔════╝╚══██╔══╝',
  '  █████╗ ███████║███████╗   ██║   ',
  '  ██╔══╝ ██╔══██║╚════██║   ██║   ',
  '  ██║    ██║  ██║███████║   ██║   ',
];

export const EMBLEM_LINES = [
  '  ⚡ ▄▀▀ ▄▀█ █▀▀ ▀█▀ ▄▄ █▀▀ █▀█ █▀▄ █▀▀',
  '     █▀  █▀█ ▀▀█  █     █▄▄ █▄█ █▄▀ ██▄',
];

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const SPINNER_COLORS = [fg(209), fg(215), fg(141), fg(81), fg(141), fg(215)];
