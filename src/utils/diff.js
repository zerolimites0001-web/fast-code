import { c, paint } from '../tui/theme.js';

export function buildDiffLines(beforeText, afterText, maxLines = 18) {
  const before = String(beforeText || '').split('\n');
  const after = String(afterText || '').split('\n');
  const out = [];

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

  const ctxBefore = Math.max(0, start - 1);
  for (let i = ctxBefore; i < start; i++) {
    out.push(paint(c.muted, `  ${String(i + 1).padStart(4)} │ ${before[i]}`));
  }

  let shown = 0;
  for (let i = start; i <= endB; i++) {
    if (shown++ >= maxLines) {
      out.push(paint(c.warn, `  ... (${endB - i + 1} removed lines)`));
      break;
    }
    out.push(paint(c.err, `- ${String(i + 1).padStart(4)} │ ${before[i]}`));
  }

  shown = 0;
  for (let i = start; i <= endA; i++) {
    if (shown++ >= maxLines) {
      out.push(paint(c.warn, `  ... (${endA - i + 1} added lines)`));
      break;
    }
    out.push(paint(c.ok, `+ ${String(i + 1).padStart(4)} │ ${after[i]}`));
  }

  const ctxAfterEnd = Math.min(after.length - 1, endA + 1);
  for (let i = endA + 1; i <= ctxAfterEnd; i++) {
    out.push(paint(c.muted, `  ${String(i + 1).padStart(4)} │ ${after[i]}`));
  }

  return out;
}
