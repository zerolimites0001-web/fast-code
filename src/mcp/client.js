import { spawn } from 'node:child_process';
import { parseSSE } from '../providers/sse.js';
import { refreshMcpOAuthToken } from './oauth.js';

const DEFAULT_TIMEOUT_MS = 15_000;

export class HttpMcpClient {
  constructor(serverConfig, { onOAuthUpdate } = {}) {
    this.config = serverConfig;
    this.onOAuthUpdate = onOAuthUpdate;
    this.sessionId = null;
    this.nextId = 1;
    this.initialized = false;
  }

  buildHeaders() {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.config.headers || {}),
    };
    const accessToken = this.config.oauth?.accessToken;
    if (accessToken) {
      headers.Authorization = `${this.config.oauth.tokenType || 'Bearer'} ${accessToken}`;
    } else if (this.config.token) {
      headers.Authorization = this.config.token.startsWith('Bearer ')
        ? this.config.token
        : `Bearer ${this.config.token}`;
    }
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
    }
    return headers;
  }

  async rpc(method, params = {}, { isNotification = false, authRetried = false } = {}) {
    const payload = {
      jsonrpc: '2.0',
      ...(isNotification ? {} : { id: this.nextId++ }),
      method,
      ...(params !== undefined ? { params } : {}),
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const res = await fetch(this.config.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });

      if (res.status === 401 && !authRetried && this.config.oauth?.refreshToken) {
        this.config.oauth = await refreshMcpOAuthToken(this.config.oauth);
        await this.onOAuthUpdate?.(this.config.oauth);
        if (res.body) await res.body.cancel().catch(() => {});
        return this.rpc(method, params, { isNotification, authRetried: true });
      }

      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;

      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`MCP ${this.config.id} HTTP ${res.status}: ${txt.slice(0, 200)}`);
      }

      if (isNotification || res.status === 202 || res.status === 204) {
        return null;
      }

      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/event-stream')) {
        let lastResult = null;
        for await (const evt of parseSSE(res.body)) {
          if (!evt.data || evt.data === '[DONE]') continue;
          try {
            const msg = JSON.parse(evt.data);
            if (msg.error) throw new Error(msg.error.message || JSON.stringify(msg.error));
            if (msg.result !== undefined) lastResult = msg.result;
          } catch (e) {
            if (e.message && !e.message.includes('JSON')) throw e;
          }
        }
        return lastResult;
      }

      const txt = await res.text();
      if (!txt.trim()) return null;
      const json = JSON.parse(txt);
      if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
      return json.result ?? json;
    } finally {
      clearTimeout(timer);
    }
  }

  async connect() {
    if (this.initialized) return;
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'fast-code', version: '0.2.0' },
    });
    await this.rpc('notifications/initialized', {}, { isNotification: true }).catch(() => {});
    this.initialized = true;
  }

  async listTools() {
    await this.connect();
    const res = await this.rpc('tools/list', {});
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name, args) {
    await this.connect();
    return this.rpc('tools/call', { name, arguments: args || {} });
  }

  close() {
    this.initialized = false;
    this.sessionId = null;
  }
}

export class StdioMcpClient {
  constructor(serverConfig) {
    this.config = serverConfig;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.initialized = false;
  }

  async ensureStarted() {
    if (this.proc) return;
    const cmd = this.config.command;
    const args = Array.isArray(this.config.args) ? this.config.args : [];
    const env = { ...process.env, ...(this.config.env || {}) };
    this.proc = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env, shell: false });

    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      let nl;
      while ((nl = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id != null && this.pending.has(msg.id)) {
            const { resolve, reject, timer } = this.pending.get(msg.id);
            clearTimeout(timer);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch {
          // Ignore non-JSON stdout noise
        }
      }
    });

    this.proc.on('close', () => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`MCP stdio server ${this.config.id} exited`));
      }
      this.pending.clear();
      this.proc = null;
      this.initialized = false;
    });
  }

  rpc(method, params = {}, { isNotification = false } = {}) {
    return new Promise(async (resolve, reject) => {
      await this.ensureStarted();
      const id = isNotification ? undefined : this.nextId++;
      const payload = { jsonrpc: '2.0', ...(id != null ? { id } : {}), method, params };
      if (!isNotification) {
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`MCP ${this.config.id} timeout calling ${method}`));
        }, DEFAULT_TIMEOUT_MS);
        this.pending.set(id, { resolve, reject, timer });
      }
      this.proc.stdin.write(JSON.stringify(payload) + '\n');
      if (isNotification) resolve(null);
    });
  }

  async connect() {
    if (this.initialized) return;
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'fast-code', version: '0.2.0' },
    });
    await this.rpc('notifications/initialized', {}, { isNotification: true });
    this.initialized = true;
  }

  async listTools() {
    await this.connect();
    const res = await this.rpc('tools/list', {});
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name, args) {
    await this.connect();
    return this.rpc('tools/call', { name, arguments: args || {} });
  }

  close() {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.initialized = false;
  }
}
