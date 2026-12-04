import { deleteSession, listSessions, loadSession, saveSession } from '../storage/sessions.js';
import { formatRelativeTime, formatTokens, shortenHome, truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal, renderSelectableList } from './overlay-base.js';
import { c, paint } from './theme.js';

export class SessionsModal {
  constructor(app) {
    this.app = app;
    this.sessions = [];
    this.idx = 0;
    this.loading = true;
    this.confirmDeleteId = null; // armed by Ctrl+D, confirmed by Enter
    this.renameId = null; // armed by Ctrl+R, confirmed by Enter
    this.renameText = '';
    this.load();
  }

  async load() {
    this.loading = true;
    this.sessions = await listSessions(50);
    const curIdx = this.sessions.findIndex((s) => s.id === this.app.state.session?.id);
    this.idx = curIdx >= 0 ? curIdx : 0;
    this.loading = false;
    this.app.render();
  }

  async handleKey(ev) {
    // 1. Rename inline sub-mode (Ctrl+R -> type -> Enter)
    if (this.renameId) {
      if (ev.name === 'escape') {
        this.renameId = null;
        this.renameText = '';
        return;
      }
      if (ev.name === 'backspace') {
        this.renameText = this.renameText.slice(0, -1);
        return;
      }
      if (ev.name === 'text' || ev.name === 'paste') {
        this.renameText += ev.text.replace(/[\r\n]/g, '');
        return;
      }
      if (ev.name === 'enter') {
        const newTitle = this.renameText.trim();
        if (newTitle) {
          const full = await loadSession(this.renameId);
          full.title = newTitle;
          await saveSession(full);
          if (this.app.state.session?.id === this.renameId) {
            this.app.state.session.title = newTitle;
          }
        }
        this.renameId = null;
        this.renameText = '';
        await this.load();
        return;
      }
      return;
    }

    // 2. Delete confirmation sub-mode (Ctrl+D -> Enter)
    if (this.confirmDeleteId) {
      if (ev.name === 'enter') {
        const deletingCurrent = this.confirmDeleteId === this.app.state.session?.id;
        await deleteSession(this.confirmDeleteId).catch(() => {});
        this.confirmDeleteId = null;
        if (deletingCurrent) {
          await this.app.startNewSession();
        }
        await this.load();
        return;
      }
      if (ev.name === 'escape' || ev.name === 'n') {
        this.confirmDeleteId = null;
        return;
      }
      // Any other key cancels armed delete
      this.confirmDeleteId = null;
    }

    // 3. Normal navigation inside Sessions Wizard
    if (ev.name === 'escape') return 'close';
    if (ev.name === 'up') {
      this.idx = Math.max(0, this.idx - 1);
      return;
    }
    if (ev.name === 'down') {
      this.idx = Math.min(Math.max(0, this.sessions.length - 1), this.idx + 1);
      return;
    }
    if (ev.name === 'n' && !ev.ctrl) {
      await this.app.startNewSession();
      return 'close';
    }

    const sel = this.sessions[this.idx];
    if (!sel) return;

    // Ctrl+D arms delete (requires Enter to confirm!)
    if (ev.ctrl && ev.name === 'd') {
      this.confirmDeleteId = sel.id;
      return;
    }

    // Ctrl+R enters inline rename mode (type + Enter to save!)
    if (ev.ctrl && ev.name === 'r') {
      this.renameId = sel.id;
      this.renameText = sel.title || '';
      return;
    }

    if (ev.name === 'enter') {
      const full = await loadSession(sel.id);
      await this.app.resumeSession(full);
      return 'close';
    }
  }

  render(baseLines, screenW, screenH) {
    const modalW = Math.min(screenW - 4, 88);
    const innerW = modalW - 4;
    const lines = [];

    if (this.loading) {
      lines.push(paint(c.muted, 'Loading saved chats...'));
    } else if (!this.sessions.length) {
      lines.push(paint(c.muted, 'No saved chats yet. Conversations auto-save after your first prompt.'));
    } else {
      const rows = renderSelectableList(this.sessions, this.idx, Math.min(11, screenH - 13), innerW, (s) => {
        const current = s.id === this.app.state.session?.id ? paint(c.ok, '● ') : '  ';
        const age = formatRelativeTime(s.updatedAt).padStart(7);
        const tok = formatTokens((s.usage?.inputTokens || 0) + (s.usage?.outputTokens || 0));
        const info = `${s.providerId}:${s.model} · ${s.messageCount} msgs · ${tok}`;
        return truncateAnsi(
          `${current}${paint(c.bright + c.bold, s.title)}  ${paint(c.muted, age)}  ${paint(c.accent, info)}`,
          innerW - 2
        );
      });
      lines.push(...rows);

      const sel = this.sessions[this.idx];
      if (sel) {
        lines.push('');
        lines.push(paint(c.border, '─'.repeat(innerW)));
        lines.push(
          truncateAnsi(
            `${paint(c.muted, 'Folder:')} ${paint(c.text, shortenHome(sel.cwd))}   ${paint(c.muted, 'ID:')} ${sel.id}`,
            innerW
          )
        );
      }

      if (this.confirmDeleteId) {
        lines.push('');
        lines.push(
          paint(
            c.err + c.bold,
            `⚠ Delete "${sel?.title || this.confirmDeleteId}"? Press Enter to confirm (Esc cancel)`
          )
        );
      } else if (this.renameId) {
        lines.push('');
        lines.push(
          `${paint(c.accent + c.bold, 'Rename chat:')} ${paint(c.bright, this.renameText)}${paint(c.brand, '▌')}  ${paint(c.muted, '(Enter save · Esc cancel)')}`
        );
      }
    }

    lines.push('');
    lines.push(paint(c.muted, '↑/↓ select · Enter resume · Ctrl+R rename+Enter · Ctrl+D+Enter delete · n new · Esc close'));

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'Sessions & Saved Chats',
      rightTitle: `${this.sessions.length} saves`,
      lines,
      width: modalW,
    });
  }
}
