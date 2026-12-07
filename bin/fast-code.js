#!/usr/bin/env node

// Ultra-fast CLI entrypoint: handles --help / --version before loading runtime modules.
const BOOT_START = performance.now();

// Persist V8 compile cache between runs: the 2nd+ launch skips re-parsing the modules.
try {
  const { enableCompileCache } = await import('node:module');
  const os = await import('node:os');
  const path = await import('node:path');
  enableCompileCache?.(path.join(os.homedir(), '.fast-code', 'compile-cache'));
} catch {}
const args = process.argv.slice(2);

if (args.includes('-v') || args.includes('--version')) {
  console.log('fast-code v0.4.0');
  process.exit(0);
}

if (args.includes('-h') || args.includes('--help')) {
  console.log(`fast-code — Pure JS zero-dependency AI coding TUI & CLI

Usage:
  fast-code [options]                  Launch full-screen interactive TUI
  fast-code -c | --resume              Resume latest saved session for cwd
  fast-code -p "fix bug in src/a.js"   Run single headless prompt and exit

Options:
  -p, --prompt <text>       One-shot headless prompt
  -c, --continue, --resume  Resume most recent saved session
  --session <id>            Resume specific saved session by ID
  --mode <plan|build>       Start in Plan or Build mode
  --provider <id>           Provider (anthropic, openai, google, kilo, nvidia, deepseek, openrouter, groq, xai, mistral, ollama, custom)
  --model <id>              Override model ID
  --base-url <url>          Override base URL for active provider
  --strict                  Ask permission even for read-only tools
  --yolo                    Skip all tool confirmation prompts
  --auto-edit               Auto-approve file edits/writes, ask only for bash
  -v, --version             Print version
  -h, --help                Print help
`);
  process.exit(0);
}

function parseArgs(argv) {
  const opts = {
    prompt: null,
    provider: null,
    model: null,
    baseUrl: null,
    permissionMode: null,
    agentMode: null,
    resumeLatest: false,
    sessionId: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-p' || a === '--prompt') opts.prompt = argv[++i] || '';
    else if (a === '-c' || a === '--continue' || a === '--resume') opts.resumeLatest = true;
    else if (a === '--session') opts.sessionId = argv[++i] || null;
    else if (a === '--mode') opts.agentMode = argv[++i] || null;
    else if (a === '--provider') opts.provider = argv[++i] || null;
    else if (a === '--model') opts.model = argv[++i] || null;
    else if (a === '--base-url') opts.baseUrl = argv[++i] || null;
    else if (a === '--strict') opts.permissionMode = 'strict';
    else if (a === '--yolo') opts.permissionMode = 'yolo';
    else if (a === '--auto-edit') opts.permissionMode = 'auto-edit';
    else if (!a.startsWith('-') && opts.prompt === null) opts.prompt = a;
  }
  return opts;
}

async function readPipedStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) {
    data += chunk.toString('utf8');
  }
  return data.trim();
}

async function main() {
  const opts = parseArgs(args);
  const cwd = process.cwd();

  const [
    { loadConfigSync },
    { detectInitialProvider, resolveApiKey, resolveProvider },
    { getModelMetadata },
    { getLatestSessionForCwd, listSessions, loadSession },
    { getQuickGitInfo, loadProjectMemory, loadSystemMd },
    { createAgentState, runAgentTurn },
    { McpManager },
  ] = await Promise.all([
    import('../src/storage/config.js'),
    import('../src/providers/registry.js'),
    import('../src/providers/metadata.js'),
    import('../src/storage/sessions.js'),
    import('../src/core/memory.js'),
    import('../src/core/agent.js'),
    import('../src/mcp/manager.js'),
  ]);

  const config = loadConfigSync();
  if (opts.permissionMode) config.permissionMode = opts.permissionMode;
  if (opts.agentMode === 'plan' || opts.agentMode === 'build') config.agentMode = opts.agentMode;

  let resumedSession = null;
  if (opts.sessionId) {
    resumedSession = await loadSession(opts.sessionId);
  } else if (opts.resumeLatest) {
    resumedSession = await getLatestSessionForCwd(cwd);
  }

  const providerId = opts.provider || resumedSession?.providerId || detectInitialProvider(config);
  let provider = resolveProvider(providerId, config);
  if (!provider) {
    console.error(`Unknown provider "${providerId}".`);
    process.exit(1);
  }
  if (opts.baseUrl) {
    provider = { ...provider, baseUrl: opts.baseUrl.replace(/\/+$/, '') };
  }

  const model =
    opts.model ||
    resumedSession?.model ||
    (opts.provider ? config.defaultModels?.[provider.id] : config.activeModel) ||
    config.defaultModels?.[provider.id] ||
    provider.defaultModel;

  const apiKey = resolveApiKey(provider, config);
  const mcpManager = new McpManager();

  const [memoryFiles, systemMd, gitInfo, meta, piped, savedSessions] = await Promise.all([
    loadProjectMemory(cwd),
    loadSystemMd(cwd),
    getQuickGitInfo(cwd),
    getModelMetadata(provider, model, apiKey, config),
    readPipedStdin(),
    listSessions(50),
  ]);

  const state = createAgentState({
    config,
    provider,
    model,
    meta,
    cwd,
    memoryFiles,
    systemMd,
    gitInfo,
    mcpManager,
    session: resumedSession,
  });

  const oneShot = [opts.prompt, piped].filter(Boolean).join('\n\n');
  if (oneShot || !process.stdin.isTTY || !process.stdout.isTTY) {
    if (!oneShot) {
      console.error('Interactive TUI requires a TTY terminal. Use -p "prompt" for non-TTY execution.');
      process.exit(1);
    }
    await mcpManager.syncFromConfig(config).catch(() => {});
    await runAgentTurn(state, oneShot, {
      onAssistantText: (_, chunk) => process.stdout.write(chunk),
      onAssistantDone: (_, usageLine) => {
        process.stdout.write('\n');
        if (usageLine) console.error(usageLine);
      },
      onToolStart: (tc, summary) => console.error(`> ${tc.name}(${summary})`),
      onToolDone: (_, res) => console.error(`  ${res.isError ? 'ERR' : 'OK'}: ${String(res.output).split('\n')[0]}`),
      onNotice: (_, msg) => console.error(msg),
    });
    mcpManager.closeAll();
    return;
  }

  const startupMs = Math.round(performance.now() - BOOT_START);
  const { TuiApp } = await import('../src/tui/app.js');
  const app = new TuiApp(state, { startupMs, sessionCount: savedSessions.length });
  await app.start();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
