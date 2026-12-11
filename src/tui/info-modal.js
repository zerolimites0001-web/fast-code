import { formatModelPricing, formatTokens, truncateAnsi } from '../utils/format.js';
import { getActiveThinking } from '../providers/thinking.js';
import { compositeCenteredModal } from './overlay-base.js';
import { c, paint } from './theme.js';

export class InfoModal {
  constructor(title, lines) {
    this.title = title;
    this.lines = lines;
  }

  async handleKey(ev) {
    if (ev.name === 'escape' || ev.name === 'enter' || ev.name === 'q') return 'close';
  }

  render(baseLines, screenW, screenH) {
    const modalW = Math.min(screenW - 4, 82);
    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: this.title,
      rightTitle: 'Enter/Esc close',
      lines: [...this.lines, '', paint(c.muted, 'Press Enter or Esc to close')],
      width: modalW,
    });
  }
}

export function buildMetaModal(state) {
  const m = state.meta || { id: state.model };
  const p = state.provider;
  const usedTok = (state.usage?.inputTokens || 0) + (state.usage?.outputTokens || 0);
  const priceStr = m.pricing ? formatModelPricing(m.pricing, ' /1M (in/out)') : 'unavailable';
  const think = getActiveThinking(state.config, p, state.model, m);
  const thinkStr = think.info.supported
    ? `${think.level?.label || 'auto'} (${think.info.kind})`
    : 'not advertised';

  const lines = [
    `${paint(c.muted, 'Provider:    ')} ${paint(c.accent + c.bold, p.label)} (${p.protocol})`,
    `${paint(c.muted, 'Endpoint:    ')} ${p.baseUrl}`,
    `${paint(c.muted, 'Model ID:    ')} ${paint(c.bright + c.bold, m.id || state.model)}${m.custom ? paint(c.brand, ' [custom]') : ''}`,
    `${paint(c.muted, 'Context:     ')} ${m.contextLength ? `${m.contextLength.toLocaleString()} tokens (used ${formatTokens(usedTok)})` : `unknown (used ${formatTokens(usedTok)})`}`,
    `${paint(c.muted, 'Max Output:  ')} ${m.maxOutputTokens ? `${m.maxOutputTokens.toLocaleString()} tokens` : 'unknown'}`,
    `${paint(c.muted, 'Vision:      ')} ${m.vision ? paint(c.ok, 'supported (read_image / read_gif)') : 'text/metadata'}`,
    `${paint(c.muted, 'Reasoning:   ')} ${m.reasoning ? paint(c.violet, 'supported') : 'standard'} ${paint(c.muted, '·')} ${paint(c.violet, thinkStr)}`,
    `${paint(c.muted, 'Pricing:     ')} ${priceStr}`,
  ];
  if (m.description) {
    lines.push('');
    lines.push(truncateAnsi(paint(c.muted, m.description), 76));
  }
  return new InfoModal('Model & Provider Metadata', lines);
}

export function buildHelpModal() {
  const rows = [
    ['Esc / Ctrl+C', 'Interrupt the current AI turn and stop its active shell command'],
    ['Enter (busy)', 'Queue another message; it runs after the current turn'],
    ['/agents', 'Inspect live subagent sessions; x interrupts the selected agent'],
    ['/goal', 'Start/inspect goals; /goal allow-all [goal] enables tools for this goal only; /goal confirm restores prompts'],
    ['/work', 'Inspect durable long-running work plans; /work pause|resume|cancel'],
    ['Tab', 'Toggle Plan Mode (architect) ↔ Build Mode (implement)'],
    ['Ctrl+K', 'Open Connect Provider Wizard (built-in + custom)'],
    ['Ctrl+P', 'Open Model Picker with live models.dev/OpenRouter metadata'],
    ['Ctrl+R', 'Open Sessions (Ctrl+R rename+Enter · Ctrl+D+Enter delete)'],
    ['Ctrl+T', 'Toggle reasoning / thinking blocks'],
    ['PgUp/Dn', 'Scroll conversation transcript'],
    ['/new', 'Start a fresh blank session'],
    ['/mcp', 'Manage MCP servers (Exa, Parallel, custom URL/token)'],
    ['/mode', 'Switch between Plan and Build mode'],
    ['/model add', 'Register a custom model ID + manual context/output'],
    ['/thinking', 'Wizard: real thinking levels for the active model'],
    ['/compact', 'Open Compact Context box & summarize history'],
    ['/permissions', 'Mode: strict | ask | auto-edit | yolo'],
    ['/init', 'Generate .fast-code/AGENTS.md for current project'],
  ];
  const lines = rows.map(([k, v]) => `${paint(c.accent + c.bold, k.padEnd(14))} ${paint(c.text, v)}`);
  return new InfoModal('fast-code Shortcuts & Commands', lines);
}
