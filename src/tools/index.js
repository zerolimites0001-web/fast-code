import { toolBash } from './bash.js';
import { toolEdit, toolGlob, toolGrep, toolLs, toolRead, toolWrite } from './fs.js';
import { toolReadGif, toolReadImage } from './media.js';

export const BUILTIN_TOOLS = [
  {
    name: 'read_file',
    description: 'Read a text file with line numbers. Supports offset (1-based line) and limit (max lines).',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute or relative to cwd)' },
        offset: { type: 'integer', description: '1-based start line number (optional, default 1)' },
        limit: { type: 'integer', description: 'Max lines to read (optional, default 300)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or overwrite an existing file with content.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path' },
        content: { type: 'string', description: 'Full file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Surgically replace an exact text snippet inside an existing file and show unified diff.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Target file path' },
        old_text: { type: 'string', description: 'Exact existing text to replace' },
        new_text: { type: 'string', description: 'Replacement text' },
        replace_all: { type: 'boolean', description: 'Replace all occurrences if true' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'ls',
    description: 'List files and directories inside a path.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (defaults to cwd)' },
      },
    },
  },
  {
    name: 'glob',
    description: 'Find files matching a glob pattern (e.g. "**/*.js"), ignoring .gitignore and node_modules.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern' },
        path: { type: 'string', description: 'Root directory (defaults to cwd)' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'grep',
    description: 'Search file contents with regex or literal text across the workspace.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex or literal pattern' },
        path: { type: 'string', description: 'File or directory to search (defaults to cwd)' },
        glob: { type: 'string', description: 'Optional file glob filter (e.g. "*.js")' },
        case_insensitive: { type: 'boolean', description: 'Case-insensitive match' },
        literal: { type: 'boolean', description: 'Treat pattern as literal string' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'bash',
    description: 'Execute a shell command in the workspace and return exit code, stdout, and stderr.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        cwd: { type: 'string', description: 'Optional working directory, relative paths resolve from the project; defaults to the user home directory' },
        timeout_ms: { type: 'integer', description: 'Timeout in ms (default 60000)' },
      },
      required: ['command'],
    },
  },
  {
    name: 'read_image',
    description: 'Read a PNG/JPEG/WEBP/SVG image, inspect dimensions, and attach it visually to context.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to image file' },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_gif',
    description: 'Read a GIF file, inspect dimensions and frame count, and attach it visually to context.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path to GIF file' },
      },
      required: ['path'],
    },
  },
  {
    name: 'spawn_agents',
    description: 'Spawn one or more specialized subagents in parallel to investigate, analyze, or execute independent subtasks.',
    readOnly: true,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: 'List of subagent tasks (1 to 4)',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', description: 'Short role title (e.g. "API Researcher", "Test Verifier")' },
              prompt: { type: 'string', description: 'Clear task prompt and expected output' },
              allow_writes: { type: 'boolean', description: 'Allow write/edit/bash tools in Build mode (default false)' },
            },
            required: ['role', 'prompt'],
          },
        },
      },
      required: ['tasks'],
    },
  },
];

export function isToolAllowedInMode(name, agentMode = 'build') {
  if (agentMode !== 'plan') return true;
  const def = BUILTIN_TOOLS.find((t) => t.name === name);
  if (!def) return true; // MCP tools are read-only web/search tools by design
  return def.readOnly === true;
}

export function getActiveToolDefinitions({ agentMode = 'build', mcpTools = [], isSubagent = false, allowSubagentWrites = false } = {}) {
  const base = BUILTIN_TOOLS.filter((t) => {
    if (isSubagent && t.noSubagent) return false;
    if (agentMode === 'plan') {
      return t.readOnly === true;
    }
    if (isSubagent && !allowSubagentWrites && !t.readOnly) {
      return false;
    }
    return true;
  });

  return [...base, ...mcpTools];
}

const TOOL_MAP = new Map(BUILTIN_TOOLS.map((t) => [t.name, t]));

export function needsPermission(toolName, permissionMode, sessionAllowed) {
  if (permissionMode === 'yolo') return false;
  if (sessionAllowed.has(toolName)) return false;

  const def = TOOL_MAP.get(toolName);
  if (permissionMode === 'strict') {
    return true;
  }
  // MCP tools & read-only tools are auto-approved in ask/auto-edit unless strict mode
  if (!def || def.readOnly) return false;
  if (permissionMode === 'auto-edit' && (toolName === 'write_file' || toolName === 'edit_file')) {
    return false;
  }
  return true;
}

/**
 * Grant a protected tool only after explicit approval. In non-interactive modes
 * there may be no approval UI; fail closed instead of silently treating that as consent.
 */
export async function authorizeTool(tc, permissionMode, sessionAllowed, askPermission, summary) {
  if (!needsPermission(tc.name, permissionMode, sessionAllowed)) return true;
  if (typeof askPermission !== 'function') return false;

  const decision = await askPermission(tc, summary);
  if (decision === 'always') {
    sessionAllowed.add(tc.name);
    return true;
  }
  return decision === 'yes';
}

export async function executeTool(name, args, ctx) {
  const { cwd, signal, state, mcpManager, runSubagents } = ctx;
  try {
    switch (name) {
      case 'read_file':
      case 'read':
        return { output: await toolRead(args, cwd), isError: false };
      case 'write_file':
      case 'write': {
        const res = await toolWrite(args, cwd);
        return { output: res.output, diffLines: res.diffLines, isError: false };
      }
      case 'edit_file':
      case 'edit': {
        const res = await toolEdit(args, cwd);
        return { output: res.output, diffLines: res.diffLines, isError: false };
      }
      case 'ls':
        return { output: await toolLs(args, cwd), isError: false };
      case 'glob':
        return { output: await toolGlob(args, cwd), isError: false };
      case 'grep':
        return { output: await toolGrep(args, cwd), isError: false };
      case 'bash':
        return await toolBash(args, cwd, { signal });
      case 'read_image':
        return { ...(await toolReadImage(args, cwd)), isError: false };
      case 'read_gif':
        return { ...(await toolReadGif(args, cwd)), isError: false };
      case 'spawn_agents':
        if (!runSubagents) {
          return { output: 'Subagents are not available in this context.', isError: true };
        }
        return await runSubagents(args.tasks || []);
      default:
        if (mcpManager?.isMcpTool(name)) {
          return await mcpManager.executeMcpTool(name, args);
        }
        return { output: `Unknown tool: ${name}`, isError: true };
    }
  } catch (err) {
    return { output: `Error in ${name}: ${err.message}`, isError: true };
  }
}
