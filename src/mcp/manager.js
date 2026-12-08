import { HttpMcpClient, StdioMcpClient } from './client.js';
import { authorizeMcpServer } from './oauth.js';
import { saveConfig } from '../storage/config.js';

const MAX_MCP_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_MCP_IMAGES = 4;

function imageAttachment(block, index, attachments) {
  const resource = block?.resource || block;
  let data = resource?.data || resource?.blob || '';
  let mimeType = resource?.mimeType || block?.mimeType || '';
  if (typeof data !== 'string' || !data) return;
  const dataUri = data.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
  if (dataUri) {
    mimeType ||= dataUri[1];
    data = dataUri[2];
  }
  if (!/^image\/(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(mimeType)) return;
  const normalized = data.replace(/\s/g, '');
  if (!/^[a-z0-9+/]*={0,2}$/i.test(normalized) || normalized.length > Math.ceil(MAX_MCP_IMAGE_BYTES * 4 / 3) + 8) return;
  const bytes = Buffer.from(normalized, 'base64');
  if (!bytes.length || bytes.length > MAX_MCP_IMAGE_BYTES || attachments.length >= MAX_MCP_IMAGES) return;
  attachments.push({
    name: resource?.name || block?.name || `mcp-image-${index + 1}`,
    mimeType: mimeType.toLowerCase(),
    data: bytes.toString('base64'),
  });
}

export function normalizeMcpToolResult(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const textParts = [];
  const attachments = [];
  for (const [index, block] of blocks.entries()) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      textParts.push(block.text);
    } else if (block?.type === 'image') {
      imageAttachment(block, index, attachments);
      if (block.mimeType) textParts.push(`[Image attachment: ${block.mimeType}]`);
    } else if (block?.type === 'resource' || block?.resource?.blob) {
      const resource = block.resource || block;
      if (String(resource.mimeType || '').startsWith('image/')) {
        imageAttachment(resource, index, attachments);
        textParts.push(`[Image resource: ${resource.name || resource.uri || resource.mimeType}]`);
      } else if (typeof resource.text === 'string') {
        textParts.push(resource.text);
      } else if (resource.uri) {
        textParts.push(`[Resource: ${resource.uri}]`);
      }
    } else if (block) {
      textParts.push(JSON.stringify(block));
    }
  }
  const output = textParts.join('\n').trim() || (attachments.length ? `${attachments.length} image attachment(s) returned by MCP.` : JSON.stringify(result, null, 2));
  return {
    output: output.length > 28_000 ? output.slice(0, 28_000) + '\n... [truncated]' : output,
    attachments,
    isError: Boolean(result?.isError),
  };
}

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
          client = srv.type === 'stdio'
            ? new StdioMcpClient(srv)
            : new HttpMcpClient(srv, { onOAuthUpdate: async () => saveConfig(config) });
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

  async loginOAuth(serverId, config, options = {}) {
    const server = config?.mcpServers?.[serverId];
    if (!server) throw new Error(`MCP server not found: ${serverId}`);
    if (server.type === 'stdio') throw new Error('OAuth login is available for HTTP MCP servers, not stdio servers.');
    const credentials = await authorizeMcpServer(server, options);
    server.oauth = credentials;
    server.enabled = true;
    await saveConfig(config);
    const existing = this.clients.get(serverId);
    existing?.close();
    this.clients.delete(serverId);
    await this.syncFromConfig(config);
    const status = this.serverStatus.get(serverId);
    if (!status?.ok) throw new Error(`OAuth succeeded, but the MCP connection failed: ${status?.error || 'unknown error'}`);
    return status;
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
      return normalizeMcpToolResult(res);
    } catch (err) {
      return { output: `MCP error (${def.serverId}/${def.remoteName}): ${err.message}`, isError: true };
    }
  }

  closeAll() {
    for (const c of this.clients.values()) c.close();
    this.clients.clear();
  }
}
