import readline from 'node:readline/promises';
import { fetchProviderModels, getModelMetadata } from '../config/metadata.js';
import { listAllProviders, resolveApiKey, resolveProvider } from '../config/providers.js';
import { CONFIG_PATH, saveConfig } from '../config/store.js';
import { c, COMPACT_ICON, formatPrice, formatTokens, paint, Spinner } from '../ui/ansi.js';
import { compactConversation, runAgentTurn } from '../agent/loop.js';
import { ensureModelsDevCatalog } from '../providers/metadata.js';
import { listModelsDevProviders } from '../providers/models-dev-providers.js';

const SLASH_COMMANDS = [
  '/help',
  '/provider',
  '/model',
  '/models',
  '/meta',
  '/key',
  '/custom',
  '/permissions',
  '/compact',
  '/clear',
  '/history',
  '/tokens',
  '/memory',
  '/thinking',
  '/init',
  '/exit',
  '/quit',
];

function completer(line) {
  if (!line.startsWith('/')) return [[], line];
  const hits = SLASH_COMMANDS.filter((cmd) => cmd.startsWith(line));
  return [hits.length ? hits : SLASH_COMMANDS, line];
}

export async function startRepl(state) {
  let rl = createRL();

  function createRL() {
    return readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      completer,
      historySize: 200,
    });
  }

  async function askLine(promptText) {
    return rl.question(promptText);
  }

  try {
    while (true) {
      const promptLabel = `${paint(c.brightCyan + c.bold, COMPACT_ICON)} ${paint(c.gray, state.provider.id)}${paint(c.dim, ':')}${paint(c.green, shortModelName(state.model))} ${paint(c.brightCyan, '›')} `;
      let input;
      try {
        input = await askLine(promptLabel);
      } catch (err) {
        if (err.code === 'ERR_USE_AFTER_CLOSE') break;
        throw err;
      }

      const trimmed = input.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith('/')) {
        const shouldExit = await handleSlashCommand(trimmed, state, askLine);
        if (shouldExit) break;
        continue;
      }

      // Pause readline during streaming & Ctrl+C handling so SIGINT aborts the LLM instead of killing REPL
      rl.close();
      let permRl = null;
      await runAgentTurn(state, trimmed, {
        askPermission: async (tc) => {
          permRl = readline.createInterface({ input: process.stdin, output: process.stdout });
          try {
            const preview = tc.name === 'bash' ? tc.args?.command : tc.args?.path || JSON.stringify(tc.args);
            console.log(paint(c.yellow, `    ? Allow ${tc.name} (${String(preview).slice(0, 120)})?`));
            const ans = (
              await permRl.question(paint(c.yellow, '      [y]es / [a]lways session / [n]o > '))
            )
              .trim()
              .toLowerCase();
            if (ans === 'a' || ans === 'always') return 'always';
            if (ans === 'y' || ans === 'yes' || ans === '') return 'yes';
            return 'no';
          } finally {
            permRl.close();
            permRl = null;
          }
        },
      });
      rl = createRL();
      console.log('');
    }
  } finally {
    rl.close();
  }
}

function shortModelName(m) {
  if (!m) return '?';
  return m.length > 28 ? m.slice(0, 26) + '..' : m;
}

async function handleSlashCommand(line, state, askLine) {
  const [cmd, ...rest] = line.split(/\s+/);
  const arg = rest.join(' ').trim();

  switch (cmd.toLowerCase()) {
    case '/exit':
    case '/quit':
      console.log(paint(c.dim, 'Bye! ⚡'));
      return true;

    case '/help':
      printHelp();
      return false;

    case '/clear':
      state.messages = [];
      console.log(paint(c.green, '✓ Conversation history cleared.'));
      return false;

    case '/thinking':
      state.config.showThinking = !state.config.showThinking;
      await saveConfig(state.config);
      console.log(paint(c.cyan, `Thinking indicator: ${state.config.showThinking ? 'ON' : 'OFF'}`));
      return false;

    case '/tokens':
    case '/history': {
      const ctx = state.meta?.contextLength ? ` / ${formatTokens(state.meta.contextLength)} ctx` : '';
      const cost = state.usage.costUsd > 0 ? ` · est. $${state.usage.costUsd.toFixed(5)}` : '';
      console.log(
        paint(
          c.cyan,
          `Messages: ${state.messages.length} · LLM turns: ${state.usage.turns} · Tokens: ${formatTokens(state.usage.inputTokens)} in / ${formatTokens(state.usage.outputTokens)} out${ctx}${cost}`
        )
      );
      return false;
    }

    case '/memory':
      if (!state.memoryFiles.length) {
        console.log(paint(c.gray, 'No project instructions or memory files found. Run /init to generate .fast-code/AGENTS.md.'));
      } else {
        for (const m of state.memoryFiles) {
          console.log(`${paint(c.green, '✓')} ${m.path} (${m.content.length} chars)`);
        }
      }
      return false;

    case '/permissions': {
      const modes = ['ask', 'auto-edit', 'yolo'];
      if (modes.includes(arg)) {
        state.config.permissionMode = arg;
        await saveConfig(state.config);
        console.log(paint(c.green, `✓ Permission mode set to: ${arg}`));
      } else {
        console.log(`Current mode: ${paint(c.bold + c.cyan, state.config.permissionMode)}`);
        console.log(paint(c.gray, 'Usage: /permissions [ask | auto-edit | yolo]'));
      }
      return false;
    }

    case '/key': {
      let key = arg;
      if (!key) {
        key = (await askLine(paint(c.cyan, `Enter API key for ${state.provider.label}: `))).trim();
      }
      if (!key) return false;
      state.config.apiKeys[state.provider.id] = key;
      await saveConfig(state.config);
      console.log(paint(c.green, `✓ Saved API key for ${state.provider.label} in ${CONFIG_PATH}`));
      return false;
    }

    case '/provider':
      await switchProvider(arg, state, askLine);
      return false;

    case '/custom':
      await createCustomProvider(state, askLine);
      return false;

    case '/models':
    case '/model':
      await pickOrListModels(cmd === '/models', arg, state, askLine);
      return false;

    case '/meta':
      await showModelMeta(state);
      return false;

    case '/compact': {
      const res = await compactConversation(state);
      if (res.compacted) {
        console.log(paint(c.green, `✓ Compacted ${res.beforeCount} → ${res.afterCount} messages.`));
      } else {
        console.log(paint(c.yellow, res.reason));
      }
      return false;
    }

    case '/init':
      await runAgentTurn(
        state,
        'Explore this repository with ls/glob/read and create a concise, accurate .fast-code/AGENTS.md file documenting stack, directory structure, build/test commands, and conventions. Create the .fast-code directory if needed.',
        {}
      );
      return false;

    default:
      console.log(paint(c.yellow, `Unknown command: ${cmd}. Type /help for options.`));
      return false;
  }
}

async function switchProvider(arg, state, askLine) {
  const providers = listAllProviders(state.config);
  const catalog = await ensureModelsDevCatalog(false);
  const existingIds = new Set(providers.map((provider) => provider.id));
  const discovered = listModelsDevProviders(catalog).filter((provider) => !existingIds.has(provider.id));
  const allProviders = [...providers, ...discovered];
  let targetId = arg;

  if (!targetId) {
    console.log(paint(c.bold + c.cyan, '\nAvailable providers:'));
    allProviders.forEach((p, idx) => {
      const hasKey = !p.requiresKey || Boolean(resolveApiKey(p, state.config));
      const badge = hasKey ? paint(c.green, '● ready') : paint(c.gray, '○ no key');
      const active = p.id === state.provider.id ? paint(c.brightCyan, ' (active)') : '';
      console.log(`  ${paint(c.cyan, String(idx + 1).padStart(2))}. ${paint(c.bold, p.id.padEnd(12))} ${p.label.padEnd(16)} ${badge}${active}`);
    });
    const choice = (await askLine(paint(c.cyan, 'Select provider # or id (blank to cancel): '))).trim();
    if (!choice) return;
    const num = Number(choice);
    targetId = !Number.isNaN(num) && allProviders[num - 1] ? allProviders[num - 1].id : choice;
  }

  const discoveredProvider = discovered.find((provider) => provider.id === targetId);
  if (discoveredProvider) {
    const baseUrl = discoveredProvider.baseUrl || (await askLine(`API base URL for ${discoveredProvider.label}: `)).trim();
    if (!baseUrl) {
      console.log(paint(c.yellow, 'Provider was not added because an API base URL is required.'));
      return;
    }
    state.config.customProviders[targetId] = {
      label: discoveredProvider.label,
      protocol: discoveredProvider.protocol,
      baseUrl,
      defaultModel: discoveredProvider.defaultModel,
      modelsEndpoint: discoveredProvider.modelsEndpoint,
      envKeys: discoveredProvider.envKeys,
      requiresKey: discoveredProvider.requiresKey,
      notes: discoveredProvider.notes,
      source: 'models.dev',
    };
  }
  const next = resolveProvider(targetId, state.config);
  if (!next) {
    console.log(paint(c.red, `Provider "${targetId}" not found. Use /custom to add one.`));
    return;
  }

  state.provider = next;
  state.config.activeProvider = next.id;
  state.model = state.config.defaultModels?.[next.id] || next.defaultModel;
  state.config.activeModel = state.model;
  state.meta = await getModelMetadata(next, state.model, resolveApiKey(next, state.config), state.config);
  await saveConfig(state.config);

  console.log(paint(c.green, `✓ Switched to ${next.label} (${state.model})`));
  if (next.requiresKey && !resolveApiKey(next, state.config)) {
    console.log(paint(c.yellow, `  ! No API key set. Run /key <api-key> or set ${next.envKeys.join(' / ')}`));
  }
}

async function createCustomProvider(state, askLine) {
  console.log(paint(c.bold + c.cyan, '\nConfigure Custom Provider:'));
  const id = (await askLine('  Provider ID (e.g. local-vllm, fireworks): ')).trim();
  if (!id) return;
  const label = (await askLine(`  Display label [${id}]: `)).trim() || id;
  const protocol = ((await askLine('  Protocol [openai | anthropic | google] (default openai): ')).trim() || 'openai').toLowerCase();
  const baseUrl = (await askLine('  Base URL (e.g. https://api.example.com/v1): ')).trim();
  if (!baseUrl) {
    console.log(paint(c.red, 'Base URL is required.'));
    return;
  }
  const defaultModel = (await askLine('  Default model ID: ')).trim();
  const apiKey = (await askLine('  API Key (optional): ')).trim();

  state.config.customProviders[id] = {
    label,
    protocol,
    baseUrl,
    defaultModel,
    requiresKey: Boolean(apiKey),
  };
  if (apiKey) state.config.apiKeys[id] = apiKey;
  const next = resolveProvider(id, state.config);
  state.provider = next;
  state.config.activeProvider = id;
  if (defaultModel) {
    state.model = defaultModel;
    state.config.activeModel = defaultModel;
    state.config.defaultModels[id] = defaultModel;
  }
  await saveConfig(state.config);
  console.log(paint(c.green, `✓ Custom provider "${id}" saved and activated.`));
}

async function pickOrListModels(listOnly, arg, state, askLine) {
  const force = arg.includes('--refresh');
  const query = arg.replace('--refresh', '').trim().toLowerCase();
  const apiKey = resolveApiKey(state.provider, state.config);

  if (!listOnly && query && !force && !query.includes('?')) {
    // Direct model switch if user passed exact or partial id like `/model deepseek-r1`
    try {
      const models = await fetchProviderModels(state.provider, apiKey, { force: false });
      const exact = models.find((m) => m.id.toLowerCase() === query);
      if (exact) {
        await applyModel(exact.id, exact, state);
        return;
      }
    } catch {
      // Allow direct assignment even if /models failed
      await applyModel(query, null, state);
      return;
    }
  }

  const spin = new Spinner(`Fetching models from ${state.provider.label}`);
  spin.start();
  let models;
  try {
    models = await fetchProviderModels(state.provider, apiKey, { force });
    spin.stop();
  } catch (err) {
    spin.stop();
    console.log(paint(c.red, `Failed to fetch models: ${err.message}`));
    if (!listOnly && query) {
      await applyModel(query, null, state);
    }
    return;
  }

  const filtered = query
    ? models.filter((m) => m.id.toLowerCase().includes(query) || (m.name || '').toLowerCase().includes(query))
    : models;

  if (!filtered.length) {
    console.log(paint(c.yellow, `No models matched "${query}".`));
    return;
  }

  const display = filtered.slice(0, 35);
  console.log(paint(c.bold + c.cyan, `\n${state.provider.label} models (${filtered.length} total, showing ${display.length}):`));
  display.forEach((m, idx) => {
    const active = m.id === state.model ? paint(c.brightCyan, ' *') : '';
    const ctx = m.contextLength ? formatTokens(m.contextLength) : '?';
    const price = m.pricing ? `$${formatPrice(m.pricing.prompt * 1e6)}/$${formatPrice(m.pricing.completion * 1e6)}` : '';
    const think = m.reasoning ? paint(c.violet, ' [reasoning]') : '';
    console.log(
      `  ${paint(c.cyan, String(idx + 1).padStart(2))}. ${paint(c.white, m.id)}${active} ${paint(c.gray, `ctx:${ctx}`)} ${paint(c.dim, price)}${think}`
    );
  });

  if (filtered.length > display.length) {
    console.log(paint(c.gray, `  ... use /models <filter> to narrow down (${filtered.length - display.length} more)`));
  }

  if (listOnly) return;

  const choice = (await askLine(paint(c.cyan, 'Select # or enter model id (blank to keep current): '))).trim();
  if (!choice) return;
  const num = Number(choice);
  const picked = !Number.isNaN(num) && display[num - 1] ? display[num - 1] : filtered.find((m) => m.id === choice);
  await applyModel(picked ? picked.id : choice, picked || null, state);
}

async function applyModel(modelId, metaObj, state) {
  state.model = modelId;
  state.config.activeModel = modelId;
  state.config.defaultModels[state.provider.id] = modelId;
  state.meta = metaObj || (await getModelMetadata(state.provider, modelId, resolveApiKey(state.provider, state.config), state.config));
  await saveConfig(state.config);
  console.log(paint(c.green, `✓ Active model: ${modelId}`));
}

async function showModelMeta(state) {
  const apiKey = resolveApiKey(state.provider, state.config);
  const spin = new Spinner('Refreshing model metadata');
  spin.start();
  try {
    const models = await fetchProviderModels(state.provider, apiKey, { force: true });
    const found = models.find((m) => m.id === state.model);
    if (found) state.meta = found;
  } catch {
    state.meta = await getModelMetadata(state.provider, state.model, apiKey, state.config);
  }
  spin.stop();

  const m = state.meta || { id: state.model };
  console.log(paint(c.bold + c.cyan, '\nModel Metadata:'));
  console.log(`  Provider:    ${state.provider.label} (${state.provider.protocol})`);
  console.log(`  Base URL:    ${state.provider.baseUrl}`);
  console.log(`  Model ID:    ${m.id}`);
  console.log(`  Context:     ${m.contextLength ? `${m.contextLength.toLocaleString()} tokens` : 'unknown'}`);
  console.log(`  Max Output:  ${m.maxOutputTokens ? `${m.maxOutputTokens.toLocaleString()} tokens` : 'unknown'}`);
  console.log(`  Reasoning:   ${m.reasoning ? 'yes' : 'no/unknown'}`);
  console.log(
    `  Pricing:     ${
      m.pricing
        ? `$${formatPrice(m.pricing.prompt * 1e6)}/1M input · $${formatPrice(m.pricing.completion * 1e6)}/1M output`
        : 'unavailable'
    }`
  );
  if (m.description) {
    console.log(`  Description: ${paint(c.dim, m.description)}`);
  }
}

function printHelp() {
  console.log(paint(c.bold + c.cyan, '\nSlash Commands:'));
  const rows = [
    ['/provider [id]', 'Switch provider (anthropic, openai, google, kilo, nvidia, deepseek, openrouter, groq, xai, mistral, ollama)'],
    ['/custom', 'Add & activate a custom OpenAI/Anthropic/Google-compatible provider'],
    ['/model [id]', 'Pick or switch model (pulls live /models + metadata; pass --refresh to bust cache)'],
    ['/models [query]', 'List & search live provider models with context/pricing metadata'],
    ['/meta', 'Refresh and inspect full metadata of active model'],
    ['/key [api-key]', 'Save API key for active provider'],
    ['/permissions [mode]', 'Set tool approval mode: ask | auto-edit | yolo'],
    ['/compact', 'Summarize & compact conversation history'],
    ['/clear', 'Reset conversation history'],
    ['/tokens', 'Show token usage and estimated session cost'],
    ['/memory', 'Reload and list loaded project instructions and memory'],
    ['/thinking', 'Toggle reasoning summary display'],
    ['/init', 'Generate .fast-code/AGENTS.md for current project'],
    ['/exit', 'Quit fast-code'],
  ];
  for (const [k, v] of rows) {
    console.log(`  ${paint(c.brightCyan, k.padEnd(22))} ${paint(c.dim, v)}`);
  }
  console.log('');
}
