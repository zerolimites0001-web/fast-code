import { saveConfig } from '../storage/config.js';
import { openBrowser } from '../mcp/oauth.js';
import { terminalLink, truncateAnsi } from '../utils/format.js';
import { compositeCenteredModal, renderSelectableList } from './overlay-base.js';
import { c, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';

export class McpModal {
  constructor(app) {
    this.app = app;
    this.step = 'list'; // 'list' | 'form' | 'testing'
    this.idx = 0;
    this.confirmDeleteId = null;
    this.formField = 0;
    this.editingId = null;
    this.draft = {
      id: '',
      name: '',
      type: 'http', // 'http' | 'stdio'
      target: '', // URL for http OR command+args for stdio
      token: '', // optional Bearer token (blank for login-free)
      oauthClientId: '', // optional OAuth client id when dynamic registration is unavailable
    };
    this.statusMsg = '';
    this.oauthUrl = '';
    this.oauthController = null;
  }

  getServerList() {
    return Object.values(this.app.state.config.mcpServers || {});
  }

  async handleKey(ev) {
    if (this.step === 'testing') {
      if (ev.name === 'escape') this.step = 'list';
      return;
    }
    if (this.step === 'oauth') {
      if (ev.name === 'escape') {
        this.oauthController?.abort(new Error('OAuth login cancelled by user.'));
        this.statusMsg = 'Cancelling OAuth login…';
        this.app.render();
      } else if (this.oauthUrl && (ev.name === 'o' || (ev.name === 'text' && ev.text.toLowerCase() === 'o'))) {
        this.statusMsg = 'Retrying browser launch…';
        this.app.render();
        const opened = await openBrowser(this.oauthUrl);
        this.statusMsg = opened
          ? 'Browser opened. Finish sign-in there; waiting for the local callback…'
          : 'Could not open a browser automatically. Use the authorization URL below, then return here.';
        this.app.render();
      }
      return;
    }

    if (this.step === 'form') {
      const fields = ['id', 'name', 'type', 'target', 'token', 'oauthClientId'];
      const key = fields[this.formField];

      if (ev.name === 'escape') {
        this.step = 'list';
        this.statusMsg = '';
        return;
      }
      if (ev.name === 'up' || (ev.name === 'tab' && ev.shift)) {
        this.formField = (this.formField - 1 + fields.length) % fields.length;
        return;
      }
      if (ev.name === 'down' || ev.name === 'tab') {
        this.formField = (this.formField + 1) % fields.length;
        return;
      }
      if (key === 'type') {
        if (ev.name === 'left' || ev.name === 'right' || (ev.name === 'text' && ev.text === ' ')) {
          this.draft.type = this.draft.type === 'http' ? 'stdio' : 'http';
        }
        return;
      }
      if (ev.name === 'backspace') {
        this.draft[key] = this.draft[key].slice(0, -1);
        return;
      }
      if (ev.name === 'text' || ev.name === 'paste') {
        this.draft[key] += ev.text.replace(/[\r\n]/g, '');
        return;
      }
      if (ev.name === 'enter') {
        if (this.formField < fields.length - 1) {
          this.formField++;
          return;
        }
        const id = (this.draft.id || this.draft.name).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
        const target = this.draft.target.trim();
        if (!id || !target) {
          this.statusMsg = 'ID and URL/Command are required.';
          return;
        }
        const entry =
          this.draft.type === 'stdio'
            ? {
                id,
                name: this.draft.name.trim() || id,
                type: 'stdio',
                command: target.split(/\s+/)[0],
                args: target.split(/\s+/).slice(1),
                enabled: true,
                description: 'Custom stdio MCP server',
              }
            : {
                id,
                name: this.draft.name.trim() || id,
                type: 'http',
                url: target,
                token: this.draft.token.trim(),
                ...(this.draft.oauthClientId.trim() || this.app.state.config.mcpServers[this.editingId]?.oauth?.clientId
                  ? { oauth: {
                      ...(this.app.state.config.mcpServers[this.editingId]?.oauth || {}),
                      clientId: this.draft.oauthClientId.trim() || this.app.state.config.mcpServers[this.editingId]?.oauth?.clientId,
                    } }
                  : {}),
                enabled: true,
                description: this.draft.token.trim() ? 'Authenticated HTTP MCP' : 'HTTP MCP with OAuth support',
              };

        if (this.editingId && this.editingId !== id) {
          delete this.app.state.config.mcpServers[this.editingId];
        }
        this.app.state.config.mcpServers[id] = entry;
        await saveConfig(this.app.state.config);
        this.step = 'testing';
        this.app.render();
        await this.app.state.mcpManager?.syncFromConfig(this.app.state.config);
        const st = this.app.state.mcpManager?.serverStatus.get(id);
        this.statusMsg = st?.ok ? `Connected ${id} (${st.count} tools)` : `Saved ${id} (${st?.error || 'ready'})`;
        this.step = 'list';
      }
      return;
    }

    // List step
    const list = this.getServerList();
    if (this.confirmDeleteId) {
      if (ev.name === 'enter') {
        delete this.app.state.config.mcpServers[this.confirmDeleteId];
        await saveConfig(this.app.state.config);
        await this.app.state.mcpManager?.syncFromConfig(this.app.state.config);
        this.statusMsg = `Removed MCP "${this.confirmDeleteId}".`;
        this.confirmDeleteId = null;
        this.idx = Math.max(0, Math.min(this.idx, this.getServerList().length - 1));
        return;
      }
      this.confirmDeleteId = null;
      if (ev.name === 'escape') return;
    }

    if (ev.name === 'escape') return 'close';
    if (ev.name === 'up') this.idx = Math.max(0, this.idx - 1);
    else if (ev.name === 'down') this.idx = Math.min(Math.max(0, list.length - 1), this.idx + 1);
    else if (ev.name === 'a' || (ev.name === 'text' && ev.text === 'a')) {
      this.editingId = null;
      this.draft = { id: '', name: '', type: 'http', target: '', token: '', oauthClientId: '' };
      this.formField = 0;
      this.statusMsg = '';
      this.step = 'form';
    } else if ((ev.name === 'o' || (ev.name === 'text' && ev.text.toLowerCase() === 'o')) && list[this.idx]) {
      await this.startOAuthLogin(list[this.idx]);
    } else if ((ev.name === 'e' || (ev.name === 'text' && ev.text === 'e')) && list[this.idx]) {
      const s = list[this.idx];
      this.editingId = s.id;
      this.draft = {
        id: s.id,
        name: s.name || s.id,
        type: s.type || 'http',
        target: s.type === 'stdio' ? [s.command, ...(s.args || [])].join(' ') : s.url || '',
        token: s.token || '',
        oauthClientId: s.oauth?.clientId || '',
      };
      this.formField = 0;
      this.statusMsg = '';
      this.step = 'form';
    } else if (ev.ctrl && ev.name === 'd' && list[this.idx]) {
      this.confirmDeleteId = list[this.idx].id;
    } else if ((ev.name === 'enter' || (ev.name === 'text' && ev.text === ' ')) && list[this.idx]) {
      const s = list[this.idx];
      s.enabled = s.enabled === false;
      await saveConfig(this.app.state.config);
      this.step = 'testing';
      this.app.render();
      await this.app.state.mcpManager?.syncFromConfig(this.app.state.config);
      this.step = 'list';
    } else if (ev.name === 'r' || (ev.name === 'text' && ev.text === 'r')) {
      this.step = 'testing';
      this.app.render();
      await this.app.state.mcpManager?.syncFromConfig(this.app.state.config);
      this.statusMsg = `Synced ${this.app.state.mcpManager?.tools.length || 0} MCP tools.`;
      this.step = 'list';
    }
  }

  async startOAuthLogin(server) {
    if (server.type === 'stdio') {
      this.statusMsg = 'OAuth login is available for HTTP MCP servers; stdio servers use their configured environment.';
      return;
    }
    this.step = 'oauth';
    this.statusMsg = 'Discovering OAuth metadata and opening the login page…';
    this.oauthUrl = '';
    this.oauthController = new AbortController();
    this.app.render();
    try {
      const status = await this.app.state.mcpManager.loginOAuth(server.id, this.app.state.config, {
        signal: this.oauthController.signal,
        onAuthorizationUrl: (url) => {
          this.oauthUrl = url;
          this.statusMsg = 'Opening the sign-in page…';
          this.app.render();
        },
        onBrowserLaunchResult: (opened) => {
          this.statusMsg = opened
            ? 'Browser opened. Finish sign-in there; waiting for the local callback…'
            : 'Could not open a browser automatically. Press O to retry or use the URL below.';
          this.app.render();
        },
      });
      this.statusMsg = `OAuth connected · ${status.count} tools available for ${server.name || server.id}.`;
    } catch (error) {
      this.statusMsg = `OAuth login failed: ${error.message}`;
    } finally {
      this.step = 'list';
      this.oauthController = null;
      await this.app.state.mcpManager?.syncFromConfig(this.app.state.config);
      this.app.render();
    }
  }

  render(baseLines, screenW, screenH, tick) {
    const modalW = Math.min(screenW - 4, 86);
    const innerW = modalW - 4;
    const lines = [];

    if (this.step === 'testing') {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      lines.push('');
      lines.push(`  ${paint(SPINNER_COLORS[tick % SPINNER_COLORS.length], frame)} ${paint(c.bright, 'Connecting & discovering MCP tools...')}`);
      lines.push('');
    } else if (this.step === 'oauth') {
      const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
      lines.push('');
      lines.push(`  ${paint(SPINNER_COLORS[tick % SPINNER_COLORS.length], frame)} ${paint(c.bright, 'MCP OAuth sign-in')}`);
      lines.push(...wrapText(this.statusMsg, innerW - 4).map((line) => `  ${paint(c.text, line)}`));
      if (this.oauthUrl) {
        lines.push('');
        lines.push(paint(c.accent + c.underline, terminalLink('Open authorization page ↗', this.oauthUrl)));
        lines.push(paint(c.accent + c.bold, 'Authorization URL (fallback):'));
        lines.push(...wrapText(this.oauthUrl, innerW - 4).map((line) => `  ${paint(c.muted, line)}`));
      }
      lines.push('');
      lines.push(paint(c.muted, 'O retries browser launch · Esc cancels · tokens stay in the local config.'));
    } else if (this.step === 'form') {
      lines.push(paint(c.accent + c.bold, this.editingId ? `Edit MCP: ${this.editingId}` : 'Add MCP Server (with or without token)'));
      lines.push('');
      const fields = [
        { k: 'id', label: 'Server ID      ', hint: 'e.g. exa, github, context7' },
        { k: 'name', label: 'Display Name   ', hint: 'e.g. Context7 Docs' },
        { k: 'type', label: 'Transport      ', hint: '←/→ toggle: http | stdio' },
        {
          k: 'target',
          label: this.draft.type === 'stdio' ? 'Command        ' : 'MCP URL        ',
          hint: this.draft.type === 'stdio' ? 'e.g. npx -y @modelcontextprotocol/server-filesystem .' : 'e.g. https://mcp.exa.ai/mcp',
        },
        { k: 'token', label: 'Bearer token   ', hint: 'optional static token; OAuth is available after saving' },
        { k: 'oauthClientId', label: 'OAuth client ID', hint: 'optional; used if dynamic client registration is unavailable' },
      ];
      fields.forEach((f, idx) => {
        const active = idx === this.formField;
        const val = this.draft[f.k] || paint(c.muted, f.hint);
        const ptr = active ? paint(c.brand + c.bold, '▸ ') : '  ';
        lines.push(
          truncateAnsi(
            `${ptr}${paint(active ? c.accent : c.muted, f.label)} ${val}${active && f.k !== 'type' ? paint(c.brand, '▌') : ''}`,
            innerW
          )
        );
      });
      if (this.statusMsg) {
        lines.push('');
        lines.push(paint(c.err, this.statusMsg));
      }
      lines.push('');
      lines.push(paint(c.muted, 'Tab/↑/↓ field · ←/→ transport · Enter next/save · Esc back'));
    } else {
      const list = this.getServerList();
      const rows = renderSelectableList(list, this.idx, Math.min(10, screenH - 13), innerW, (s) => {
        const enabled = s.enabled !== false;
        const st = this.app.state.mcpManager?.serverStatus.get(s.id);
        const badge = !enabled
          ? paint(c.muted, '○ disabled')
          : st?.ok
            ? paint(c.ok, `● ${st.count} tools`)
            : st?.error
              ? paint(c.err, '✕ error')
              : paint(c.warn, '◐ pending');
        const auth = s.oauth?.accessToken ? paint(c.ok, ' [OAuth connected]')
          : s.oauth?.clientId ? paint(c.accent, ' [OAuth ready]')
            : s.token ? paint(c.muted, ' [token]') : paint(c.muted, ' [no-login]');
        const target = s.type === 'stdio' ? `${s.command} ${(s.args || []).join(' ')}` : s.url;
        return truncateAnsi(
          `${paint(c.bright + c.bold, (s.name || s.id).padEnd(16))} ${badge}${auth}  ${paint(c.muted, target)}`,
          innerW - 2
        );
      });
      lines.push(...rows);

      const sel = list[this.idx];
      if (sel) {
        const st = this.app.state.mcpManager?.serverStatus.get(sel.id);
        if (st?.error) {
          lines.push('');
          lines.push(truncateAnsi(paint(c.err, `Last error: ${st.error}`), innerW));
        }
      }
      if (this.confirmDeleteId) {
        lines.push('');
        lines.push(paint(c.err + c.bold, `⚠ Delete MCP "${this.confirmDeleteId}"? Press Enter to confirm (Esc cancel)`));
      } else if (this.statusMsg) {
        lines.push('');
        lines.push(paint(c.ok, truncateAnsi(this.statusMsg, innerW)));
      }
      lines.push('');
      lines.push(paint(c.muted, 'Enter/Space toggle · a add · e edit · o OAuth login · r refresh · Ctrl+D delete · Esc close'));
    }

    return compositeCenteredModal(baseLines, screenW, screenH, {
      title: 'MCP Servers (Exa, Parallel & Custom)',
      rightTitle: `${this.app.state.mcpManager?.tools.length || 0} tools`,
      lines,
      width: modalW,
    });
  }
}
