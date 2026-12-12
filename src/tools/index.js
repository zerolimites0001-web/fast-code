import { toolBash } from './bash.js';
import { toolEdit, toolGlob, toolGrep, toolLs, toolRead, toolWrite, resolveSafePath } from './fs.js';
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
        cwd: { type: 'string', description: 'Optional working directory; relative paths resolve from the project and the default is the current project directory' },
        timeout_ms: { type: 'integer', description: 'Timeout in ms (default 60000, max 21600000 / 6 hours)' },
        background: { type: 'boolean', description: 'Start this command in the background and return a job ID immediately' },
      },
      required: ['command'],
    },
  },
  {
    name: 'wait_command',
    description: 'Wait for a background shell command to finish and return its output; can wait for a limited duration and resume later.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: 'Background command job ID returned by bash' },
        timeout_ms: { type: 'integer', description: 'How long to wait (default 30000, max 300000)' },
      },
      required: ['job_id'],
    },
  },
  {
    name: 'command_status',
    description: 'Inspect one background command or list all background commands in this session.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: { job_id: { type: 'string', description: 'Optional command job ID' } },
    },
  },
  {
    name: 'stop_command',
    description: 'Stop a running background shell command by job ID.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: { job_id: { type: 'string', description: 'Background command job ID' } },
      required: ['job_id'],
    },
  },
  {
    name: 'manage_memory',
    description: 'Read or maintain the repository’s permanent .fast-code/MEMORY.md (legacy root MEMORY.md is supported). Use concise, verified, reusable facts only; choose a predefined topic, deduplicate notes, update stale facts, and never store secrets or temporary task chatter. This bounded tool can edit only the nearest project memory file; it cannot choose an arbitrary path.',
    readOnly: false,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['read', 'add', 'replace', 'remove'], description: 'Read all permanent notes, add a note, replace an exact note, or remove an exact note' },
        topic: { type: 'string', enum: ['project', 'architecture', 'commands', 'conventions', 'decisions', 'preferences', 'pitfalls', 'questions'], description: 'Structured MEMORY.md section for the note' },
        entry: { type: 'string', description: 'Concise factual note to add or replacement text' },
        old_entry: { type: 'string', description: 'Exact existing note text (without the leading dash) to replace or remove' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_work',
    description: 'Maintain a durable, resumable plan for substantial multi-step goals. Give every task concrete acceptance criteria. For goals that build/change software, apps, games, or user-facing UI, include relevant polish and actual test/build/run/playtest verification; for organization, file-management, research, or administrative goals, require only appropriate observable results and never invent unrelated tests or browser checks. Record evidence and checkpoints, iterate on real failures, and pause only when blocked or awaiting the user.',
    readOnly: true,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update_task', 'checkpoint', 'status', 'pause', 'resume', 'complete', 'cancel'], description: 'Operation to perform on the session work plan' },
        goal: { type: 'string', description: 'Overall user goal, required for create' },
        tasks: {
          type: 'array',
          description: 'Ordered tasks for create (maximum 40), each with clear acceptance criteria. Add test/run/playtest tasks only when the goal changes software or the user explicitly requested runtime verification; otherwise use an observable-result task.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Stable task ID; generated if omitted' },
              title: { type: 'string', description: 'Short task description' },
              acceptance: { type: 'string', description: 'Concrete acceptance criteria' },
            },
            required: ['title', 'acceptance'],
          },
        },
        task_id: { type: 'string', description: 'Task to update' },
        task_status: { type: 'string', enum: ['queued', 'in_progress', 'completed', 'blocked'], description: 'New task status; completed requires concrete evidence appropriate to the task' },
        note: { type: 'string', description: 'Current findings or task notes' },
        acceptance: { type: 'string', description: 'Concrete expected outcome/acceptance criterion; can repair older plans that lack one' },
        evidence: { type: 'string', description: 'Concrete observed result showing the task acceptance criteria were met; test/run evidence only when relevant to a software/product goal' },
        checkpoint: {
          type: 'object',
          properties: {
            summary: { type: 'string', description: 'What has been done and current state' },
            current_task_id: { type: 'string' },
            files_changed: { type: 'array', items: { type: 'string' } },
            decisions: { type: 'array', items: { type: 'string' } },
            tests_run: { type: 'array', items: { type: 'string' } },
            next_steps: { type: 'array', items: { type: 'string' } },
            blockers: { type: 'array', items: { type: 'string' } },
          },
          required: ['summary'],
        },
        reason: { type: 'string', description: 'Reason for pausing or cancelling' },
      },
      required: ['action'],
    },
  },
  {
    name: 'configure_subagents',
    description: 'Choose which provider/model subagents use by default for this session, set a one-batch temporary profile, or clear it. Task-specific provider_id/model on spawn_agents override these profiles.',
    readOnly: true,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        provider_id: { type: 'string', description: 'Provider ID from the configured provider list' },
        model: { type: 'string', description: 'Model ID available on that provider' },
        scope: { type: 'string', enum: ['session', 'next_batch', 'clear'], description: 'Persistent session default, one spawn batch only, or clear the profile' },
      },
    },
  },
  {
    name: 'wait_agents',
    description: 'Wait for running subagents, optionally only selected IDs; a subagent notification can wake the wait early.',
    readOnly: true,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Optional subagent IDs; defaults to all active agents' },
        timeout_ms: { type: 'integer', description: 'Wait duration (default 30000, max 300000)' },
      },
    },
  },
  {
    name: 'notify_parent',
    description: 'Send an important update or request to the main agent immediately. Use urgent=true to interrupt its current model response and wake it to handle the message.',
    readOnly: true,
    subagentOnly: true,
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'Concise message to the main agent' },
        urgent: { type: 'boolean', description: 'Interrupt the main agent response to wake it immediately' },
      },
      required: ['message'],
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
    description: 'Spawn one or more isolated-context subagents concurrently. By default return immediately so the main agent can continue; use wait_agents to pause for results. Choose provider/model per task or configure a session default first.',
    readOnly: true,
    noSubagent: true,
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: 'List of subagent tasks (1 to 4); all tasks are started concurrently',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', description: 'Short role title (e.g. "API Researcher", "Test Verifier")' },
              prompt: { type: 'string', description: 'Clear task prompt and expected output' },
              allow_writes: { type: 'boolean', description: 'Allow write/edit/bash tools in Build mode (default false)' },
              provider_id: { type: 'string', description: 'Optional temporary provider override for this subagent task' },
              model: { type: 'string', description: 'Optional temporary model override for this subagent task' },
            },
            required: ['role', 'prompt'],
          },
        },
        background: { type: 'boolean', description: 'Return immediately with subagent IDs so the main agent can work; use wait_agents later. Defaults to true.' },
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
    if (!isSubagent && t.subagentOnly) return false;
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
  // The user explicitly enabled persistent memory; edits are confined to structured .fast-code/MEMORY.md.
  if (toolName === 'manage_memory') return false;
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
  const { cwd, signal, state, mcpManager, runSubagents, waitSubagents, configureSubagents, manageWork, manageMemory, notifyParent, backgroundJobs, owner = 'main' } = ctx;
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
        if (args.background) {
          if (!backgroundJobs) return { output: 'Background command manager is unavailable.', isError: true };
          const execCwd = args.cwd ? resolveSafePath(cwd, args.cwd) : cwd;
          return backgroundJobs.start({ command: args.command, cwd: execCwd, timeoutMs: args.timeout_ms, owner });
        }
        return await toolBash(args, cwd, { signal });
      case 'wait_command':
        return backgroundJobs ? backgroundJobs.wait(args.job_id, args.timeout_ms, owner) : { output: 'Background command manager is unavailable.', isError: true };
      case 'command_status': {
        if (!backgroundJobs) return { output: 'Background command manager is unavailable.', isError: true };
        const status = backgroundJobs.status(args.job_id, owner);
        if (args.job_id && !status) return { output: `Unknown command job: ${args.job_id}`, isError: true };
        return { output: JSON.stringify(status, null, 2), isError: false };
      }
      case 'stop_command':
        return backgroundJobs ? backgroundJobs.stop(args.job_id, owner) : { output: 'Background command manager is unavailable.', isError: true };
      case 'manage_memory':
        return manageMemory ? await manageMemory(args) : { output: 'Permanent memory management is unavailable.', isError: true };
      case 'manage_work':
        return manageWork ? await manageWork(args) : { output: 'Durable work-plan management is unavailable.', isError: true };
      case 'configure_subagents':
        return configureSubagents ? await configureSubagents(args) : { output: 'Subagent profile management is unavailable.', isError: true };
      case 'wait_agents':
        return waitSubagents ? await waitSubagents(args) : { output: 'Subagent waiting is unavailable.', isError: true };
      case 'notify_parent':
        return notifyParent ? await notifyParent(args) : { output: 'Parent notifications are only available inside a subagent.', isError: true };
      case 'read_image':
        return { ...(await toolReadImage(args, cwd)), isError: false };
      case 'read_gif':
        return { ...(await toolReadGif(args, cwd)), isError: false };
      case 'spawn_agents':
        if (!runSubagents) {
          return { output: 'Subagents are not available in this context.', isError: true };
        }
        return await runSubagents(args.tasks || [], args);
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
