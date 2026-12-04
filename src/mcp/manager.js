import { HttpMcpClient, StdioMcpClient } from './client.js';

export class McpManager {
  constructor() {
    this.clients = new Map();
    this.tools = []; // { exposedName, serverId, remoteName, description, parameters, readOnly: true }
    this.serverStatus = new Map(); // id -> { ok, count, error }
  }

  async syncFromConfig(config) {
    const servers = config?.mcpServers || {};
    const activeIds = new Set(Object.keys(servers).filter((id) => servers[id]?.enabled !== false));

    // Close removed/disabled servers
    for (const [id, client] of this.clients.entries()) {
      if (!activeIds.has(id)) {
        client.close();
        this.clients.delete(id);
        this.serverStatus.delete(id);
      }
    }

    const discovered = [];
    await Promise.all(
      [...activeIds].map(async (id) => {
        const srv = servers[id];
        let client = this.clients.get(id);
        if (!client) {
          client = srv.type === 'stdio' ? new StdioMcpClient(srv) : new HttpMcpClient(srv);
          this.clients.set(id, client);
        }
        try {
          const remoteTools = await client.listTools();
          this.serverStatus.set(id, { ok: true, count: remoteTools.length, error: null });
          for (const rt of remoteTools) {
            const safeServer = id.replace(/[^a-zA-Z0-9_-]/g, '_');
            const safeTool = String(rt.name || 'tool').replace(/[^a-zA-Z0-9_-]/g, '_');
            const exposedName = `mcp__${safeServer}__${safeTool}`.slice(0, 64);
            discovered.push({
              exposedName,
              serverId: id,
              remoteName: rt.name,
              description: `[MCP ${srv.name || id}] ${rt.description || rt.name}`,
              parameters: rt.inputSchema || { type: 'object', properties: {} },
              readOnly: true,
            });
          }
        } catch (err) {
          this.serverStatus.set(id, { ok: false, count: 0, error: err.message });
        }
      })
    );

    this.tools = discovered;
    return discovered;
  }

  async testServer(serverCfg) {
    const client = serverCfg.type === 'stdio' ? new StdioMcpClient(serverCfg) : new HttpMcpClient(serverCfg);
    try {
      const list = await client.listTools();
      return { ok: true, tools: list };
    } finally {
      if (serverCfg.type === 'stdio') client.close();
    }
  }

  getToolDefinitions() {
    return this.tools.map((t) => ({
      name: t.exposedName,
      description: t.description,
      readOnly: true,
      parameters: t.parameters,
    }));
  }

  isMcpTool(name) {
    return this.tools.some((t) => t.exposedName === name);
  }

  async executeMcpTool(exposedName, args) {
    const def = this.tools.find((t) => t.exposedName === exposedName);
    if (!def) {
      return { output: `MCP tool not found: ${exposedName}`, isError: true };
    }
    const client = this.clients.get(def.serverId);
    if (!client) {
      return { output: `MCP server not connected: ${def.serverId}`, isError: true };
    }
    try {
      const res = await client.callTool(def.remoteName, args);
      const blocks = Array.isArray(res?.content) ? res.content : [];
      const text = blocks
        .map((b) => (b.type === 'text' ? b.text : JSON.stringify(b)))
        .join('\n')
        .trim();
      const output = text || JSON.stringify(res, null, 2);
      return {
        output: output.length > 28_000 ? output.slice(0, 28_000) + '\n... [truncated]' : output,
        isError: Boolean(res?.isError),
      };
    } catch (err) {
      return { output: `MCP error (${def.serverId}/${def.remoteName}): ${err.message}`, isError: true };
    }
  }

  closeAll() {
    for (const c of this.clients.values()) c.close();
    this.clients.clear();
  }
}
