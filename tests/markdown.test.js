import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdownLines } from '../src/utils/markdown.js';
import { stripAnsi, visibleLength } from '../src/utils/format.js';

const sampleTable = `Aqui está uma tabela para testar:

| ID | Nome do Item | Status | Categoria |
| :--- | :--- | :--- | :--- |
| 001 | Floresta Amazônica | Ativo | Bioma |
| 002 | Mata Atlântica | Ativo | Bioma |
| 003 | Cerrado | Pendente | Bioma |
| 004 | Caatinga | Verificado | Bioma |`;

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

test('ordinary Markdown lists keep their existing numbered and nested bullet formatting', () => {
  const rendered = renderMarkdownLines('1. Item um\n2. Item dois\n   - Subitem', 64).map(stripAnsi);
  assert.deepEqual(rendered, ['1. Item um', '2. Item dois', '   • Subitem']);
});
