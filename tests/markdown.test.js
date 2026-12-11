import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdownLines } from '../src/utils/markdown.js';
import { stripAnsi, terminalLink, visibleLength } from '../src/utils/format.js';

const sampleTable = `Aqui está uma tabela para testar:

| ID | Nome do Item | Status | Categoria |
| :--- | :--- | :--- | :--- |
| 001 | Floresta Amazônica | Ativo | Bioma |
| 002 | Mata Atlântica | Ativo | Bioma |
| 003 | Cerrado | Pendente | Bioma |
| 004 | Caatinga | Verificado | Bioma |`;

test('terminal hyperlinks remain clickable while measuring as ordinary text', () => {
  const link = terminalLink('Open login', 'https://example.test/authorize?state=123');
  assert.match(link, /\x1b\]8;;https:\/\/example\.test\/authorize\?state=123\x1b\\/);
  assert.equal(stripAnsi(link), 'Open login');
  assert.equal(visibleLength(link), 'Open login'.length);
});

test('Markdown tables render as a calm, aligned terminal table instead of raw pipe syntax', () => {
  const rendered = renderMarkdownLines(sampleTable, 64).map(stripAnsi);
  const tableLines = rendered.slice(2);
  assert.ok(tableLines.some((line) => line.includes('Nome do Item')));
  assert.ok(tableLines.some((line) => line.includes('Floresta Amazônica')));
  assert.ok(tableLines.every((line) => !line.includes('|')));
  assert.ok(tableLines.every((line) => visibleLength(line) <= 64));
  assert.equal(tableLines.filter((line) => line.includes('ID') || /^00[1-4]\s/.test(line)).length, 5);
});

test('narrow Markdown tables switch to readable stacked rows without overflowing', () => {
  const rendered = renderMarkdownLines(sampleTable, 30).map(stripAnsi);
  assert.ok(rendered.some((line) => line.includes('Nome do Item:')));
  assert.match(rendered.join(' '), /Floresta\s+Amazônica/);
  assert.ok(rendered.every((line) => visibleLength(line) <= 30));
  assert.ok(rendered.every((line) => !line.includes('|')));
});

test('Markdown headings render all levels including H4 without exposing hash markers', () => {
  const rendered = renderMarkdownLines('# Title\n## Subtitle\n### Section\n#### Subsection\n##### Detail\n###### Note', 64).map(stripAnsi);
  assert.deepEqual(rendered, ['Title', 'Subtitle', 'Section', ' Subsection', '  Detail', '   Note']);
  assert.ok(rendered.every((line) => !line.includes('#')));
});

test('definition lists render terms and descriptions compactly without orphaned colons', () => {
  const rendered = renderMarkdownLines('6. Definitions\n\nTUI\n: Text User Interface, a terminal-based user interface.\n\nANSI\n: Escape-code conventions for colors and cursor movement.', 48).map(stripAnsi);
  const joined = rendered.join('\n');
  assert.match(joined, /TUI — Text User Interface/);
  assert.match(joined, /ANSI — Escape-code conventions/);
  assert.ok(rendered.every((line) => !/^\s*:/.test(line)));
  assert.ok(rendered.every((line) => visibleLength(line) <= 48));
});

test('ordinary Markdown lists keep their existing numbered and nested bullet formatting', () => {
  const rendered = renderMarkdownLines('1. Item um\n2. Item dois\n   - Subitem', 64).map(stripAnsi);
  assert.deepEqual(rendered, ['1. Item um', '2. Item dois', '   • Subitem']);
});
