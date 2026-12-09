// Pure-JS line-level markdown formatter returning styled terminal lines (no stdout side effects).
import { c, paint } from '../tui/theme.js';
import { padRightAnsi, visibleLength, wrapText } from './format.js';

export function renderMarkdownLines(text, maxWidth = 80) {
  const width = Math.max(12, maxWidth);
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inCode = false;
  let codeLang = '';

  for (let lineIndex = 0; lineIndex < rawLines.length; lineIndex++) {
    const line = rawLines[lineIndex];
    const trimmed = line.trimStart();

    const headerCells = splitTableRow(line);
    const separatorCells = lineIndex + 1 < rawLines.length ? splitTableRow(rawLines[lineIndex + 1]) : null;
    if (!inCode && headerCells?.length && isTableSeparator(separatorCells)) {
      const tableRows = [];
      let nextLine = lineIndex + 2;
      while (nextLine < rawLines.length) {
        const cells = splitTableRow(rawLines[nextLine]);
        if (!cells || !cells.some((cell) => cell.trim())) break;
        tableRows.push(cells);
        nextLine++;
      }
      out.push(...renderMarkdownTable(headerCells, tableRows, width));
      lineIndex = nextLine - 1;
      continue;
    }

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

    if (/^#{1,6}\s+/.test(line)) {
      const m = line.match(/^(#{1,6})\s+(.*)$/);
      const level = m[1].length;
      const style = level === 1 ? c.bold + c.accentBright
        : level === 2 ? c.bold + c.accent
          : level === 3 ? c.bold + c.text
            : level === 4 ? c.bold + c.violet
              : level === 5 ? c.bold + c.text
                : c.bold + c.muted;
      const indent = ' '.repeat(Math.max(0, level - 3));
      for (const w of wrapText(m[2], width - indent.length)) {
        out.push(indent + paint(style, formatInlinePlainAware(w)));
      }
      continue;
    }

    const definition = parseDefinitionBlock(rawLines, lineIndex);
    if (!inCode && definition) {
      out.push(...renderDefinitionBlock(definition.term, definition.definitions, width));
      lineIndex = definition.lastLine;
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

function parseDefinitionBlock(lines, index) {
  const term = String(lines[index] || '').trim();
  if (!term || /^[:#>`|*-]/.test(term) || /^\d+\.\s/.test(term) || term.startsWith('```')) return null;

  let next = index + 1;
  while (next < lines.length && !String(lines[next]).trim()) next++;
  const definitions = [];
  while (next < lines.length) {
    const match = String(lines[next]).match(/^\s*:\s*(.*)$/);
    if (!match) break;
    definitions.push(match[1]);
    next++;
  }
  return definitions.length ? { term, definitions, lastLine: next - 1 } : null;
}

function renderDefinitionBlock(term, definitions, width) {
  const styledTerm = paint(c.bold + c.accent, formatInlinePlainAware(term));
  const prefixWidth = visibleLength(term) + 3;
  const useInlineTerm = prefixWidth < Math.max(12, Math.floor(width * 0.45));
  const prefix = useInlineTerm ? `${styledTerm}${paint(c.muted, ' — ')}` : '';
  const indent = useInlineTerm ? ' '.repeat(prefixWidth) : '  ';
  const descriptionWidth = Math.max(12, width - visibleLength(useInlineTerm ? `${term} — ` : '  '));
  const lines = [];

  definitions.forEach((definition, index) => {
    const wrapped = wrapText(definition, descriptionWidth);
    if (useInlineTerm && index === 0) lines.push(`${prefix}${formatInlinePlainAware(wrapped[0] || '')}`);
    else {
      if (!useInlineTerm && index === 0) lines.push(styledTerm);
      lines.push(`${useInlineTerm ? indent : '  '}${formatInlinePlainAware(wrapped[0] || '')}`);
    }
    for (const continuation of wrapped.slice(1)) lines.push(`${indent}${formatInlinePlainAware(continuation)}`);
  });
  return lines;
}

function splitTableRow(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed.includes('|')) return null;
  const cells = [];
  let cell = '';
  let escaped = false;
  let inCode = false;
  for (let index = 0; index < trimmed.length; index++) {
    const char = trimmed[index];
    if (escaped) {
      cell += char;
      escaped = false;
    } else if (char === '\\') {
      escaped = true;
    } else if (char === '`') {
      inCode = !inCode;
      cell += char;
    } else if (char === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += char;
    }
  }
  if (escaped) cell += '\\';
  cells.push(cell.trim());
  if (trimmed.startsWith('|')) cells.shift();
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) cells.pop();
  return cells.length ? cells : null;
}

function isTableSeparator(cells) {
  return Boolean(cells?.length && cells.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s/g, ''))));
}

function wrapTableCell(value, width) {
  const limit = Math.max(1, width);
  const words = String(value || '').replace(/<br\s*\/?\s*>/gi, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let current = '';
  for (const word of words) {
    if (visibleLength(current ? `${current} ${word}` : word) <= limit) {
      current = current ? `${current} ${word}` : word;
      continue;
    }
    if (current) lines.push(current);
    current = '';
    let fragment = '';
    for (const char of word) {
      if (fragment && visibleLength(fragment + char) > limit) {
        lines.push(fragment);
        fragment = char;
      } else {
        fragment += char;
      }
    }
    current = fragment;
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function renderMarkdownTable(headers, rows, maxWidth) {
  const count = Math.max(headers.length, ...rows.map((row) => row.length));
  const normalizedHeaders = Array.from({ length: count }, (_, index) => headers[index] || `Column ${index + 1}`);
  const normalizedRows = rows.map((row) => Array.from({ length: count }, (_, index) => row[index] || ''));
  const naturalWidths = normalizedHeaders.map((header, index) => Math.min(
    maxWidth,
    Math.max(visibleLength(header), ...normalizedRows.map((row) => visibleLength(row[index] || '')))
  ));
  const minimumWidths = normalizedHeaders.map((header, index) => Math.min(naturalWidths[index], Math.max(3, Math.min(8, visibleLength(header)))));
  const gap = 2;
  const totalWidth = (widths) => widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
  const widths = [...naturalWidths];

  while (totalWidth(widths) > maxWidth) {
    let reduceIndex = -1;
    for (let index = 0; index < widths.length; index++) {
      if (widths[index] <= minimumWidths[index]) continue;
      if (reduceIndex < 0 || widths[index] - minimumWidths[index] > widths[reduceIndex] - minimumWidths[reduceIndex]) reduceIndex = index;
    }
    if (reduceIndex < 0) break;
    widths[reduceIndex]--;
  }

  if (totalWidth(minimumWidths) > maxWidth) return renderStackedTable(normalizedHeaders, normalizedRows, maxWidth);

  const renderRow = (cells, style) => {
    const wrapped = cells.map((cell, index) => wrapTableCell(cell, widths[index]));
    const lineCount = Math.max(...wrapped.map((cellLines) => cellLines.length));
    const lines = [];
    for (let lineIndex = 0; lineIndex < lineCount; lineIndex++) {
      const pieces = wrapped.map((cellLines, index) => {
        const value = formatInlinePlainAware(cellLines[lineIndex] || '');
        const styled = style ? paint(style, value) : value;
        return padRightAnsi(styled, widths[index]);
      });
      lines.push(pieces.join(' '.repeat(gap)).trimEnd());
    }
    return lines;
  };

  const lines = renderRow(normalizedHeaders, c.bold + c.accent);
  lines.push(paint(c.border, widths.map((width) => '─'.repeat(width)).join(' '.repeat(gap))));
  for (const row of normalizedRows) lines.push(...renderRow(row, null));
  return lines;
}

function renderStackedTable(headers, rows, width) {
  const lines = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    if (rowIndex) lines.push('');
    lines.push(paint(c.accent + c.bold, row[0] || `Item ${rowIndex + 1}`));
    for (let column = 1; column < headers.length; column++) {
      const prefix = `  ${headers[column]}: `;
      const contentWidth = Math.max(12, width - visibleLength(prefix));
      const wrapped = wrapTableCell(row[column], contentWidth);
      wrapped.forEach((part, index) => lines.push(`${index === 0 ? prefix : ' '.repeat(visibleLength(prefix))}${formatInlinePlainAware(part)}`));
    }
  }
  return lines;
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
