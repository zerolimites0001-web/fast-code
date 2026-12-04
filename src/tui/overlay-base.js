import { renderBox } from './components.js';
import { c, paint } from './theme.js';
import { padRightAnsi, stripAnsi } from '../utils/format.js';

export function compositeCenteredModal(baseLines, screenW, screenH, modalOpts) {
  const modalW = Math.min(screenW - 4, modalOpts.width || 78);
  const boxLines = renderBox({
    title: modalOpts.title,
    rightTitle: modalOpts.rightTitle || 'Esc close',
    lines: modalOpts.lines,
    width: modalW,
    borderColor: modalOpts.borderColor || c.accent,
    titleColor: modalOpts.titleColor || c.brand,
  });

  const startRow = Math.max(1, Math.floor((screenH - boxLines.length) / 2));
  const leftCols = Math.max(0, Math.floor((screenW - modalW) / 2));
  const leftPad = ' '.repeat(leftCols);

  const out = baseLines.map((ln) => paint(c.subtle, stripAnsi(ln)));
  for (let i = 0; i < boxLines.length; i++) {
    const row = startRow + i;
    if (row >= 0 && row < screenH) {
      out[row] = leftPad + boxLines[i];
    }
  }
  return out;
}

export function renderSelectableList(items, selectedIdx, maxRows, width, renderRow) {
  if (!items.length) {
    return [paint(c.muted, '  (no items)')];
  }
  const sel = Math.max(0, Math.min(selectedIdx, items.length - 1));
  const count = Math.min(items.length, maxRows);
  const start = Math.max(0, Math.min(sel - Math.floor(count / 2), items.length - count));
  const slice = items.slice(start, start + count);

  const rows = [];
  slice.forEach((item, i) => {
    const idx = start + i;
    const active = idx === sel;
    const prefix = active ? paint(c.brand + c.bold, '▸ ') : '  ';
    const content = padRightAnsi(prefix + renderRow(item, active, width - 2), width);
    rows.push(active ? paint(c.selBg, content) : content);
  });

  if (items.length > count) {
    rows.push(paint(c.muted, `  Showing ${start + 1}-${start + count} of ${items.length} (↑/↓ to scroll)`));
  }
  return rows;
}
