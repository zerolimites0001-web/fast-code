import {
  getThinkingLevels,
  getThinkingSetting,
  resolveThinkingLevel,
  setThinkingSetting,
} from '../providers/thinking.js';
import { saveConfig } from '../storage/config.js';
import { truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal, renderSelectableList } from './overlay-base.js';
import { c, paint } from './theme.js';

export class ThinkingModal {
  constructor(app) {
    this.app = app;
    this.info = getThinkingLevels(app.state.provider, app.state.model, app.state.meta);
    this.currentId = getThinkingSetting(app.state.config, app.state.provider, app.state.model);
    this.idx = Math.max(0, this.info.levels.findIndex((l) => l.id === this.currentId));
  }

  async handleKey(ev) {
    if (ev.name === 'escape') return 'close';
    if (ev.name === 'up') this.idx = Math.max(0, this.idx - 1);
    else if (ev.name === 'down') this.idx = Math.min(this.info.levels.length - 1, this.idx + 1);
    else if (ev.name === 'text' && ev.text.toLowerCase() === 'd') {
      this.app.state.config.showThinking = !this.app.state.config.showThinking;
      await saveConfig(this.app.state.config);
      this.app.pushNotice(
        'info',
        `Thinking display: ${this.app.state.config.showThinking ? 'expanded' : 'compact'}`
      );
    } else if (ev.name === 'enter') {
      const level = this.info.levels[this.idx];
      if (!level) return;
      setThinkingSetting(this.app.state.config, this.app.state.provider, this.app.state.model, level.id);
      await saveConfig(this.app.state.config);
      this.app.pushNotice(
        'ok',
        `Thinking level for ${this.app.state.model}: ${level.label}` +
          (level.description ? ` · ${level.description}` : '')
      );
      return 'close';
    }
  }

  render(baseLines, screenW, screenH) {
    const modalW = Math.min(screenW - 4, 82);
    const innerW = modalW - 4;
    const lines = [];
    const p = this.app.state.provider;
    const active = resolveThinkingLevel(this.info, this.currentId);

    lines.push(
      `${paint(c.accent + c.bold, p.label)} ${paint(c.muted, '·')} ${paint(c.bright + c.bold, this.app.state.model)}`
    );
    lines.push(
      `${paint(c.muted, 'Reasoning:')} ${
        this.info.supported ? paint(c.ok, 'supported') : paint(c.warn, 'not advertised')
      } ${paint(c.muted, `· current:`)} ${paint(c.violet + c.bold, active?.label || 'auto')}`
    );
    if (this.info.note) lines.push(paint(c.muted, truncateAnsi(this.info.note, innerW)));
    lines.push('');

    const rows = renderSelectableList(this.info.levels, this.idx, Math.min(10, screenH - 12), innerW, (level) => {
      const isCurrent = level.id === this.currentId;
      const mark = isCurrent ? paint(c.ok, ' ✓') : '';
      const budget =
        level.budgetTokens != null
          ? paint(c.muted, ` budget:${level.budgetTokens}`)
          : level.thinkingBudget != null
            ? paint(c.muted, ` budget:${level.thinkingBudget}`)
            : level.effort
              ? paint(c.muted, ` effort:${level.effort}`)
              : '';
      return truncateAnsi(
        `${paint(c.bright, level.label.padEnd(9))}${mark}${budget} ${paint(c.muted, level.description || '')}`,
        innerW - 2
      );
    });
    lines.push(...rows);

    lines.push('');
    lines.push(
      paint(
        c.muted,
        `Thinking display: ${this.app.state.config.showThinking ? 'expanded' : 'compact'} (press d to toggle)`
      )
    );
    lines.push(paint(c.muted, '↑/↓ select · Enter activate level · d toggle display · Esc close'));

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Thinking Levels',
      rightTitle: this.info.kind,
      lines,
      width: modalW,
    });
  }
}
