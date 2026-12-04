import { compactConversation } from '../core/agent.js';
import { formatTokens, wrapText } from '../utils/format.js';
import { compositeCenteredModal } from './overlay-base.js';
import { c, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';

export class CompactModal {
  constructor(app) {
    this.app = app;
    this.running = true;
    this.result = null;
    this.error = null;
    this.beforeTokens = (app.state.usage?.inputTokens || 0) + (app.state.usage?.outputTokens || 0);
    this.beforeMsgs = app.state.messages.length;
    this.run();
  }

  async run() {
    try {
      this.result = await compactConversation(this.app.state);
      if (this.result?.compacted) {
        this.app.refreshTranscriptFromMessages();
      }
    } catch (err) {
      this.error = err.message;
    } finally {
      this.running = false;
      this.app.render();
    }
  }

  async handleKey(ev) {
    if (!this.running && (ev.name === 'enter' || ev.name === 'escape' || ev.name === 'q')) {
      return 'close';
    }
  }

  render(baseLines, screenW, screenH, tick) {
    const modalW = Math.min(screenW - 4, 76);
    const innerW = modalW - 4;
    const lines = [];

    if (this.running) {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      const col = SPINNER_COLORS[tick % SPINNER_COLORS.length];
      lines.push('');
      lines.push(`  ${paint(col + c.bold, frame)} ${paint(c.bright, 'Compacting conversation history...')}`);
      lines.push(`  ${paint(c.muted, `Messages: ${this.beforeMsgs} · Tokens tracked: ${formatTokens(this.beforeTokens)}`)}`);
      lines.push('');
    } else if (this.error) {
      lines.push(paint(c.err, `✕ Compaction failed: ${this.error}`));
      lines.push('');
      lines.push(paint(c.muted, 'Press Enter or Esc to close'));
    } else if (this.result?.compacted) {
      lines.push(paint(c.ok + c.bold, `✓ Context compacted: ${this.result.beforeCount} → ${this.result.afterCount} messages`));
      lines.push('');
      if (this.result.summaryPreview) {
        lines.push(paint(c.accent, 'Summary snapshot:'));
        for (const w of wrapText(this.result.summaryPreview + '...', innerW - 2).slice(0, 6)) {
          lines.push(`  ${paint(c.text, w)}`);
        }
      }
      lines.push('');
      lines.push(paint(c.muted, 'Press Enter or Esc to continue'));
    } else {
      lines.push(paint(c.warn, this.result?.reason || 'Nothing to compact.'));
      lines.push('');
      lines.push(paint(c.muted, 'Press Enter or Esc to close'));
    }

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Compact Context (/compact)',
      rightTitle: this.running ? 'working...' : 'done',
      lines,
      width: modalW,
      borderColor: this.running ? c.accent : this.error ? c.err : c.ok,
    });
  }
}
