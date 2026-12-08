import { compositeCenteredModal } from './overlay-base.js';
import { c, paint } from './theme.js';
import { truncateAnsi, wrapText } from '../utils/format.js';

export class AgentsModal {
  constructor(app) {
    this.app = app;
    this.selected = Math.max(0, (app.state.subagents || []).length - 1);
    this.scroll = 0;
  }

  get agents() {
    return this.app.state.subagents || [];
  }

  async handleKey(ev) {
    if (ev.name === 'escape' || ev.name === 'q' || (ev.name === 'text' && ev.text.toLowerCase() === 'q')) return 'close';
    if (ev.name === 'up') this.selected = Math.max(0, this.selected - 1);
    else if (ev.name === 'down') this.selected = Math.min(Math.max(0, this.agents.length - 1), this.selected + 1);
    else if (ev.name === 'x' || (ev.name === 'text' && ev.text === 'x')) {
      this.agents[this.selected]?.controller?.abort(new Error('Interrupted by user'));
      this.app.scheduleRender();
    } else if (ev.name === 'text' && ev.text === 'X') {
      for (const agent of this.agents) {
        if (agent.status === 'running') agent.controller?.abort(new Error('Interrupted by user'));
      }
      this.app.scheduleRender();
    } else if (ev.name === 'pageup') this.scroll = Math.max(0, this.scroll - 8);
    else if (ev.name === 'pagedown') this.scroll += 8;
  }

  render(baseLines, screenW, screenH) {
    const width = Math.min(screenW - 4, 86);
    const innerW = width - 6;
    const lines = [];
    if (!this.agents.length) {
      lines.push(paint(c.muted, 'No subagent sessions yet.'));
      lines.push(paint(c.muted, 'When the agent delegates work, each session appears here.'));
    } else {
      const count = Math.min(this.agents.length, 5);
      const start = Math.max(0, Math.min(this.selected - Math.floor(count / 2), this.agents.length - count));
      lines.push(paint(c.muted, 'Sessions · ↑/↓ select · Enter not required · x interrupt · X interrupt all · Esc close'));
      for (let i = start; i < start + count; i++) {
        const agent = this.agents[i];
        const statusColor = agent.status === 'running' || agent.status === 'queued' ? c.accent
          : agent.status === 'completed' ? c.ok : agent.status === 'interrupted' ? c.warn : c.err;
        const prefix = i === this.selected ? paint(c.brand + c.bold, '▸ ') : '  ';
        lines.push(truncateAnsi(`${prefix}${paint(c.bold, agent.role)}  ${paint(statusColor, agent.statusText || agent.status)}  ${paint(c.muted, `step ${agent.step || 0}`)}`, innerW));
      }

      const selected = this.agents[this.selected];
      if (selected) {
        lines.push('');
        lines.push(paint(c.accent + c.bold, 'TASK'));
        lines.push(...wrapText(selected.prompt || '(no task prompt)', innerW).slice(0, 3).map((line) => `  ${line}`));
        lines.push('');
        lines.push(paint(c.accent + c.bold, 'LIVE OUTPUT'));
        const events = (selected.events || []).slice(-8);
        if (selected.currentText) events.push({ type: 'assistant', text: selected.currentText });
        if (!events.length) lines.push(paint(c.muted, '  Waiting for the first update…'));
        for (const event of events) {
          const color = event.type === 'error' ? c.err : event.type === 'tool' ? c.violet : event.type === 'result' ? c.muted : c.text;
          const label = event.type === 'tool' ? '⚙' : event.type === 'error' ? '✕' : event.type === 'result' ? '↳' : '✦';
          const wrapped = wrapText(String(event.text || ''), innerW - 4).slice(0, 4);
          wrapped.forEach((line, index) => lines.push(`  ${paint(color, index === 0 ? `${label} ${line}` : `  ${line}`)}`));
        }
        if (selected.error) lines.push(paint(c.err, `  ${selected.error}`));
      }
    }
    lines.push('');
    lines.push(paint(c.muted, 'Tip: sending a normal message while the main agent works adds it to the queue. Esc stops the main turn.'));
    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Subagent Sessions (/agents)',
      rightTitle: `${this.agents.filter((a) => a.status === 'running').length} running`,
      lines,
      width,
      borderColor: this.agents.some((a) => a.status === 'running') ? c.accent : c.borderActive,
    });
  }
}
