import { c, paint } from './theme.js';
import { padRightAnsi, truncateAnsi, visibleLength } from '../utils/format.js';

export const SLASH_MENU = [
  { cmd: '/new', desc: 'Start a new blank session' },
  { cmd: '/sessions', desc: 'Browse, resume, rename (Ctrl+R) or delete (Ctrl+D) chats' },
  { cmd: '/agents', desc: 'Inspect live subagent sessions and interrupt an agent' },
  { cmd: '/goal', desc: 'Goal controls: /goal allow-all [goal] or /goal confirm' },
  { cmd: '/work', desc: 'Inspect, pause, resume, or cancel a durable long-running work plan' },
  { cmd: '/attach', desc: 'Attach local images: /attach image.png [image2.jpg] -- prompt' },
  { cmd: '/mode', desc: 'Switch Plan / Build mode (or press Tab)' },
  { cmd: '/mcp', desc: 'Manage MCP servers (Exa, Parallel, custom URL/token)' },
  { cmd: '/connect', desc: 'Open Connect Provider Wizard (Ctrl+K)' },
  { cmd: '/model add', desc: 'Register a custom model ID (metadata or manual context/output)' },
  { cmd: '/model', desc: 'Pick model with live metadata (Ctrl+P)' },
  { cmd: '/models', desc: 'List & refresh provider models' },
  { cmd: '/compact', desc: 'Compact conversation context (opens compact box)' },
  { cmd: '/save', desc: 'Save / rename current session' },
  { cmd: '/meta', desc: 'Inspect active model & provider metadata' },
  { cmd: '/permissions', desc: 'Set permission mode: strict | ask | auto-edit | yolo' },
  { cmd: '/thinking', desc: 'Wizard with real thinking levels for this model' },
  { cmd: '/memory', desc: 'Reload and show loaded instructions and memory files' },
  { cmd: '/init', desc: 'Generate .fast-code/AGENTS.md for this project' },
  { cmd: '/clear', desc: 'Clear current chat messages' },
  { cmd: '/help', desc: 'Show keyboard shortcuts & commands' },
  { cmd: '/exit', desc: 'Quit fast-code' },
];

export class ComposerState {
  constructor() {
    this.text = '';
    this.cursor = 0;
    this.history = [];
    this.historyIdx = -1;
    this.slashIdx = 0;
    this.pastes = new Map(); // token -> raw pasted text
  }

  getSlashSuggestions() {
    if (!this.text.startsWith('/') || this.text.includes('\n')) return [];
    const q = this.text.split(/\s+/)[0].toLowerCase();
    if (this.text.includes(' ')) return [];
    return SLASH_MENU.filter((item) => item.cmd.startsWith(q));
  }

  insert(str) {
    this.text = this.text.slice(0, this.cursor) + str + this.text.slice(this.cursor);
    this.cursor += str.length;
    this.slashIdx = 0;
  }

  insertPaste(rawText) {
    const clean = String(rawText || '').replace(/\r\n/g, '\n');
    const lineCount = clean.split('\n').length;
    if (lineCount >= 3 || clean.length >= 220) {
      let token = `[📋 texto colado ${lineCount} linhas]`;
      let n = 2;
      while (this.pastes.has(token)) {
        token = `[📋 texto colado ${lineCount} linhas #${n++}]`;
      }
      this.pastes.set(token, clean);
      this.insert(token);
      return;
    }
    this.insert(clean);
  }

  expandPastes(displayText) {
    let out = displayText;
    for (const [token, raw] of this.pastes.entries()) {
      out = out.split(token).join(raw);
    }
    return out;
  }

  backspace() {
    if (this.cursor === 0) return;
    // Delete entire paste pill at once if cursor is right after it
    for (const token of this.pastes.keys()) {
      if (this.text.slice(0, this.cursor).endsWith(token)) {
        this.text = this.text.slice(0, this.cursor - token.length) + this.text.slice(this.cursor);
        this.cursor -= token.length;
        return;
      }
    }
    this.text = this.text.slice(0, this.cursor - 1) + this.text.slice(this.cursor);
    this.cursor -= 1;
    this.slashIdx = 0;
  }

  del() {
    if (this.cursor >= this.text.length) return;
    this.text = this.text.slice(0, this.cursor) + this.text.slice(this.cursor + 1);
  }

  moveLeft() {
    if (this.cursor > 0) this.cursor--;
  }

  moveRight() {
    if (this.cursor < this.text.length) this.cursor++;
  }

  moveWordLeft() {
    let i = this.cursor;
    while (i > 0 && /\s/.test(this.text[i - 1])) i--;
    while (i > 0 && !/\s/.test(this.text[i - 1])) i--;
    this.cursor = i;
  }

  moveWordRight() {
    let i = this.cursor;
    const n = this.text.length;
    while (i < n && /\s/.test(this.text[i])) i++;
    while (i < n && !/\s/.test(this.text[i])) i++;
    this.cursor = i;
  }

  moveHome() {
    this.cursor = 0;
  }

  moveEnd() {
    this.cursor = this.text.length;
  }

  deleteWordBack() {
    if (this.cursor === 0) return;
    const before = this.text.slice(0, this.cursor).replace(/\S+\s*$/, '');
    this.text = before + this.text.slice(this.cursor);
    this.cursor = before.length;
  }

  clear() {
    this.text = '';
    this.cursor = 0;
    this.slashIdx = 0;
    this.pastes.clear();
  }

  submit() {
    const display = this.text;
    const expanded = this.expandPastes(display);
    if (display.trim()) {
      this.history.push(display);
      if (this.history.length > 100) this.history.shift();
    }
    this.historyIdx = -1;
    this.clear();
    return { display, expanded };
  }

  historyPrev() {
    if (!this.history.length) return;
    if (this.historyIdx === -1) this.historyIdx = this.history.length - 1;
    else if (this.historyIdx > 0) this.historyIdx--;
    this.text = this.history[this.historyIdx] || '';
    this.cursor = this.text.length;
  }

  historyNext() {
    if (this.historyIdx === -1) return;
    if (this.historyIdx < this.history.length - 1) {
      this.historyIdx++;
      this.text = this.history[this.historyIdx] || '';
    } else {
      this.historyIdx = -1;
      this.text = '';
    }
    this.cursor = this.text.length;
  }
}

export function renderSlashPopup(composer, width) {
  const hits = composer.getSlashSuggestions();
  if (!hits.length) return [];
  const boxW = Math.min(width - 2, 76);
  const innerW = boxW - 4;
  const maxShow = Math.min(hits.length, 8);
  const sel = Math.min(composer.slashIdx, hits.length - 1);
  const start = Math.max(0, Math.min(sel - 3, hits.length - maxShow));
  const slice = hits.slice(start, start + maxShow);

  const lines = [paint(c.border, `╭─ ${paint(c.accent + c.bold, 'Commands')} ${'─'.repeat(Math.max(4, boxW - 14))}╮`)];
  slice.forEach((item, i) => {
    const actualIdx = start + i;
    const active = actualIdx === sel;
    const rowText = `${paint(active ? c.brand + c.bold : c.accent, item.cmd.padEnd(14))} ${paint(c.muted, item.desc)}`;
    const cell = padRightAnsi(truncateAnsi(rowText, innerW), innerW);
    const body = active ? paint(c.selBg, cell) : cell;
    lines.push(`${paint(c.border, '│')} ${body} ${paint(c.border, '│')}`);
  });
  lines.push(paint(c.border, `╰${'─'.repeat(boxW - 2)}╯`));
  return lines;
}

export function renderPathCompletionPopup(matches, selectedIndex, width) {
  if (!matches?.length) return [];
  const boxW = Math.min(width - 2, 76);
  const innerW = boxW - 4;
  const maxShow = Math.min(matches.length, 7);
  const selected = Math.min(Math.max(0, selectedIndex), matches.length - 1);
  const start = Math.max(0, Math.min(selected - 2, matches.length - maxShow));
  const shown = matches.slice(start, start + maxShow);
  const title = matches.length === 1 ? 'Path' : `Paths · Tab cycles ${matches.length} matches`;
  const lines = [paint(c.border, `╭─ ${paint(c.accent + c.bold, title)} ${'─'.repeat(Math.max(4, boxW - title.length - 5))}╮`)];
  shown.forEach((match, index) => {
    const active = start + index === selected;
    const suffix = match.isDirectory ? '/' : '';
    const text = `${match.value.endsWith('/') ? match.value.slice(0, -1) : match.value}${suffix}`;
    const cell = padRightAnsi(truncateAnsi(paint(active ? c.brand + c.bold : c.accent, text), innerW), innerW);
    lines.push(`${paint(c.border, '│')} ${active ? paint(c.selBg, cell) : cell} ${paint(c.border, '│')}`);
  });
  lines.push(paint(c.border, `╰${'─'.repeat(boxW - 2)}╯`));
  return lines;
}

export function renderComposerBox({ composer, width, busy, agentMode, queueCount = 0 }) {
  const innerW = Math.max(16, width - 6);
  const raw = composer.text;
  const placeholder = busy
    ? paint(c.muted, `Agent is running${queueCount ? ` · ${queueCount} queued` : ''}... (Esc interrupt, Enter queues a message)`)
    : paint(c.muted, `Ask fast-code [${agentMode.toUpperCase()}], paste multi-line, Tab switch mode, or / commands...`);

  const lines = [];
  const borderCol = agentMode === 'plan' ? c.violet : c.borderActive;
  const topBorder = paint(borderCol, `╭${'─'.repeat(width - 2)}╮`);
  const botBorder = paint(borderCol, `╰${'─'.repeat(width - 2)}╯`);

  let cursorRowOffset = 0;
  let cursorCol = 5;

  if (!raw) {
    lines.push(`${paint(borderCol, '│')} ${paint(c.brand + c.bold, '❯')} ${padRightAnsi(placeholder, innerW)} ${paint(borderCol, '│')}`);
    cursorRowOffset = 0;
    cursorCol = 5;
  } else {
    const visualRows = [];
    const rawLines = raw.split('\n');
    let offsetSoFar = 0;
    let foundCursor = false;

    for (let li = 0; li < rawLines.length; li++) {
      const ln = rawLines[li];
      if (ln.length === 0) {
        if (!foundCursor && composer.cursor === offsetSoFar) {
          cursorRowOffset = visualRows.length;
          cursorCol = 5;
          foundCursor = true;
        }
        visualRows.push('');
      } else {
        for (let pos = 0; pos < ln.length; pos += innerW) {
          const chunk = ln.slice(pos, pos + innerW);
          const absStart = offsetSoFar + pos;
          const absEnd = absStart + chunk.length;
          if (!foundCursor && composer.cursor >= absStart && composer.cursor <= absEnd) {
            cursorRowOffset = visualRows.length;
            cursorCol = 5 + visibleLength(chunk.slice(0, composer.cursor - absStart));
            foundCursor = true;
          }
          visualRows.push(chunk);
        }
      }
      offsetSoFar += ln.length + 1;
    }

    const visibleRows = visualRows.slice(-4);
    const hiddenAbove = visualRows.length - visibleRows.length;
    cursorRowOffset = Math.max(0, cursorRowOffset - hiddenAbove);

    visibleRows.forEach((vr, idx) => {
      const prefix = idx === 0 && hiddenAbove === 0 ? paint(c.brand + c.bold, '❯') : paint(c.muted, '·');
      lines.push(`${paint(borderCol, '│')} ${prefix} ${padRightAnsi(paint(c.bright, vr), innerW)} ${paint(borderCol, '│')}`);
    });
  }

  const footer = paint(
    c.muted,
    truncateAnsi(
      ' Enter send · Tab Plan/Build · Esc interrupt · Wheel/PgUp/Dn scroll · / commands · Ctrl+P models · Ctrl+K connect · Ctrl+R saves',
      width
    )
  );

  return {
    boxLines: [topBorder, ...lines, botBorder, footer],
    cursorRowOffset: 1 + cursorRowOffset,
    cursorCol,
  };
}
