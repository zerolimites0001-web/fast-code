<div align="center">

<img src="docs/banner.svg" alt="fast-code" width="100%" />

# fast-code

**A Claude Code–style AI coding agent that starts in milliseconds. Pure JavaScript, zero dependencies, full-screen TUI and headless CLI.**

[![CI](https://github.com/zerolimites0001-web/fast-code/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zerolimites0001-web/fast-code/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-a3e635?style=for-the-badge)](LICENSE)
[![Node.js 18+](https://img.shields.io/badge/node-%E2%89%A518-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-22d3ee?style=for-the-badge)](#-why-fast-code)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-8b5cf6?style=for-the-badge)](CONTRIBUTING.md)

[Features](#-features) ·
[Install](#-install) ·
[Usage](#-usage) ·
[Keybinds](#-keybinds) ·
[Providers](#-providers) ·
[Architecture](#-architecture) ·
[Security](#-security) ·
[License](#-license)

</div>

---

## ⚡ Why fast-code

Most agent CLIs drag in hundreds of megabytes of dependencies and take a second or two just to boot. **fast-code** is a single-command, dependency-free implementation: plain Node.js, native streams, a hand-rolled terminal UI, and a V8 compile cache that makes every launch after the first one noticeably faster.

- **0 runtime dependencies** — nothing to audit, nothing to install, nothing to break
- **Fast startup** — `--help`/`--version` resolve before any runtime module is loaded
- **Full-screen TUI** — alternate screen buffer, synchronized frames, raw-mode keyboard and bracketed paste
- **Headless mode** — pipe prompts, script it, run it in CI
- **Bring your own model** — Anthropic, OpenAI, Gemini, NVIDIA NIM, DeepSeek, OpenRouter, Groq, xAI, Mistral, Ollama, or any custom OpenAI/Anthropic-compatible endpoint

---

## ✨ Features

| | Feature | Details |
|---|---|---|
| ⚡ | **Instant boot** | Compile cache in `~/.fast-code/compile-cache`; fast paths for `-h`/`-v`. |
| 🧙 | **Connect Provider Wizard** | `Ctrl+K` to add a provider, paste a key, and run a live connection test. |
| 🔎 | **Live model picker** | `Ctrl+P` searches `/models` output with context window and pricing metadata, cached for 12h. |
| 🧠 | **Reasoning support** | Anthropic thinking signatures, Gemini `thoughtSignature`, and OpenAI `reasoning_content`. |
| 🛠️ | **Real tools** | `read_file`, `write_file`, `edit_file`, `ls`, `glob`, `grep`, `bash`, `read_image`, `read_gif`, `spawn_agents`. |
| 🖥️ | **Bash command preview** | Every `bash` call shows the full command in a bordered box (up to 4 lines, with a `+N more lines` note). |
| 📦 | **Huge command output** | Up to 50,000 chars are returned; anything larger is written in full to a temp file and the path is shown. |
| 🔌 | **MCP client** | Stdio and HTTP MCP servers, discovered automatically and exposed as tools; HTTP servers support OAuth 2.1 + PKCE login, and MCP image/screenshot results are forwarded to vision models. |
| 🧭 | **models.dev providers** | The Connect wizard discovers supported provider endpoints and model defaults from the live models.dev catalog, with a manual refresh and search. |
| 💾 | **Persistent sessions** | Auto-save, list, resume, and delete conversations per working directory. |
| 🏁 | **Long-running goals** | Codex-inspired `/goal` objective runner backed by a durable task ledger, evidence-gated completion, milestone checkpoints, automatic context compaction, crash recovery, unbounded cycles, and a 12-hour per-run safety window. |
| 🧠 | **Permanent memory** | Structured `.fast-code/MEMORY.md` with topic-scoped read/add/replace/remove operations, loaded from disk for every turn. |
| 🖼️ | **Image prompts** | Attach one or more local images with `/attach image.png [another.jpg] -- prompt`, with provider-native vision payloads. |
| 🧰 | **Background command jobs** | Run approved shell commands for up to six hours; inspect, wait, and stop them without blocking the agent. |
| 🎯 | **Modes & permissions** | Plan/Build agent modes; `ask`, `auto-edit`, and `yolo` permission levels. |
| 📝 | **Project memory** | `.fast-code/SYSTEM.md`, `.fast-code/AGENTS.md`, and `.fast-code/MEMORY.md` keep agent files out of the project root; legacy root files remain readable. Instructions reload every turn. |
| 🧵 | **Compact conversations** | `/compact` summarizes long sessions so you do not blow the context window. |
| 🧩 | **Custom model IDs** | Register any model ID per provider, with auto-fetched metadata or manual context/output values. |
| 🧠 | **Thinking levels** | `/thinking` opens a wizard with the model's real levels (Anthropic budgets, Gemini budgets, OpenAI effort). |
| 🎨 | **Hand-built UI** | ANSI markdown renderer, colored diffs, floating slash menu, modal compositor. |
| 🪶 | **Sessions stay local** | Config, keys, cache, and history live in `~/.fast-code`. |

---

## 🚀 Install

Requires **Node.js 18+**. No package manager needed.

```bash
git clone https://github.com/zerolimites0001-web/fast-code.git
cd fast-code

chmod +x bin/fast-code.js
node bin/fast-code.js          # run directly

npm link                       # optional: installs `fast-code`, `fc`, `fastc`
```

Once linked, just type `fc` from any project directory.

---

## 🖥️ Usage

```bash
# Full-screen interactive TUI
fc

# Resume the latest saved session for this directory
fc --resume

# Resume a specific session
fc --session <id>

# Headless one-shot prompt
fc -p "explain this project"

# Pipe input straight in
cat src/core/agent.js | fc -p "review this file"

# Pick provider/model on the fly
fc --provider nvidia --model deepseek-ai/deepseek-v3.2 -p "refactor tools/fs.js"

# Kilo AI Gateway (API key optional for free models)
fc --provider kilo --model kilo-auto/free -p "explain this project"

# Custom or self-hosted endpoint
fc --base-url http://localhost:11434/v1 --model qwen2.5-coder:14b
```

### Flags

| Flag | Description |
|---|---|
| `-p, --prompt <text>` | One-shot headless prompt and exit. |
| `-c, --continue, --resume` | Resume the most recent session for the current directory. |
| `--session <id>` | Resume a specific saved session. |
| `--mode <plan\|build>` | Start in Plan (read-only reasoning) or Build mode. |
| `--provider <id>` | Force a provider. |
| `--model <id>` | Override the model ID. |
| `--base-url <url>` | Override the provider base URL. |
| `--strict` | Ask permission even for read-only tools. |
| `--auto-edit` | Auto-approve file edits, still ask for `bash`. |
| `--yolo` | Skip every confirmation. Use with care. |
| `-v, --version` / `-h, --help` | Print version or help and exit instantly. |

---

## ⌨️ Keybinds

| Key | Action |
|---|---|
| `Ctrl+K` | Connect Provider Wizard (built-in, custom, connection test) |
| `Ctrl+P` | Model picker (live `/models`, context + pricing, `Ctrl+R` to refresh) |
| `Ctrl+R` | Saved sessions (Enter resume, `n` new, `d` delete) |
| `Enter` while busy | Queue another message to send after the active turn |
| `/agents` | Inspect live subagent sessions; press `x` to interrupt the selected subagent |
| `Esc` while busy | Interrupt the active model response and stop its current shell process |
| `Ctrl+T` | Toggle thinking/reasoning blocks |
| `PgUp` / `PgDn` | Scroll the transcript |
| `/` | Floating slash command menu |
| `Ctrl+C` | Abort the active generation, or quit when idle |

### Slash commands

`/connect` · `/provider` · `/model` · `/models` · `/mode` · `/permissions` · `/thinking` · `/save` · `/resume` · `/sessions` · `/agents` · `/goal` · `/work` · `/new` · `/compact` · `/clear` · `/memory` · `/mcp` · `/meta` · `/init` · `/help` · `/exit`

### Long-running goals

For substantial tasks, ask fast-code to break the goal into verifiable milestones and keep working until the plan is verified. It saves task state and checkpoints in the session and periodically compacts older conversation history. Agent and subagent model/tool loops have no cycle-count limit. A `/goal` run has a 12-hour safety window; at the end it saves a checkpoint and returns control so you can inspect progress, then explicitly authorize another run with `/goal resume`. `/goal <objective>` starts a durable plan; `/goal` inspects progress; `/goal pause`, `/goal resume`, and `/goal clear` control it. To avoid repeated per-tool prompts for one goal, enter `/goal allow-all <objective>` at launch, run `/goal allow-all` on an existing plan, or press `[g] All tools for this goal` in a permission prompt; this scoped approval is saved with the plan, not applied globally. `/goal confirm` restores normal prompts. Plan completion also requires concrete acceptance criteria for every task, successful task evidence, and a checkpoint with a real test/run/playtest result. `/work start [goal]` and `/work [pause|resume|cancel]` are aliases. Shell commands still follow the configured permission mode; background jobs default to five minutes and can be allowed up to six hours.

Use `/attach image.png [another.jpg] -- describe what you want` to include one or more local images in a prompt. Attached images are sent directly to the model so it won't redundantly reread the same files. `Tab` completes slash commands and filesystem paths; directories retain a trailing `/`. Project and global `MEMORY.md` files are refreshed and reviewed for every turn. The agent can use `manage_memory` to read, add, replace, or remove concise, verified notes by topic; it avoids storing secrets.

---

## 🔌 Providers

| Provider | Protocol | Default model | Env key |
|---|---|---|---|
| Anthropic | Messages API | `claude-sonnet-4-20250514` | `ANTHROPIC_API_KEY` |
| OpenAI | Chat Completions | `gpt-4.1` | `OPENAI_API_KEY` |
| Google Gemini | Native REST | `gemini-2.5-flash` | `GEMINI_API_KEY` / `GOOGLE_API_KEY` |
| Kilo AI Gateway | Chat Completions | `kilo-auto/free` | `KILO_API_KEY` (optional for free models) |
| NVIDIA NIM | Chat Completions | `deepseek-ai/deepseek-v3.2` | `NVIDIA_API_KEY` / `NVAPI_KEY` |
| DeepSeek | Chat Completions | `deepseek-chat` | `DEEPSEEK_API_KEY` |
| OpenRouter | Chat Completions | `anthropic/claude-sonnet-4` | `OPENROUTER_API_KEY` |
| Groq | Chat Completions | `llama-3.3-70b-versatile` | `GROQ_API_KEY` |
| xAI | Chat Completions | `grok-3-beta` | `XAI_API_KEY` |
| Mistral | Chat Completions | `devstral-small-latest` | `MISTRAL_API_KEY` |
| Ollama | Local OpenAI-compatible | `qwen2.5-coder:14b` | — |
| Custom | OpenAI / Anthropic / Google | your choice | your choice |

Keys can come from the environment or be stored by the Connect Provider Wizard. Built-in endpoints can be overridden with `providerOverrides`, and `customProviders` lets you register any compatible server.

---

## 🔌 MCP support

Add servers under `mcpServers` in `~/.fast-code/config.json`:

```json
{
  "mcpServers": {
    "fs-tools": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "enabled": true
    },
    "remote": {
      "type": "http",
      "url": "https://example.com/mcp",
      "enabled": true
    }
  }
}
```

Tools discovered from MCP servers are merged into the agent toolset and shown in the `/mcp` panel.

---

## 🧱 Architecture

```text
fast-code/
├── bin/
│   └── fast-code.js           # entrypoint: fast --help/--version, arg parsing, TUI or headless
├── docs/
│   └── banner.svg             # repository artwork
├── scripts/
│   └── check.mjs              # zero-dep syntax check for every source file
├── src/
│   ├── core/
│   │   ├── agent.js           # multi-turn loop, tool execution, /compact
│   │   └── memory.js          # SYSTEM.md / AGENTS.md loader, precedence + git context
│   ├── providers/
│   │   ├── registry.js        # built-in provider catalog + custom providers
│   │   ├── metadata.js        # live /models fetcher + OpenRouter enrichment + cache
│   │   ├── sse.js             # zero-dep ReadableStream SSE parser
│   │   ├── openai.js          # OpenAI-compatible streaming + reasoning_content
│   │   ├── anthropic.js       # Messages API + thinking signatures
│   │   ├── google.js          # Gemini streamGenerateContent + thoughtSignature
│   │   └── index.js           # unified streamChat dispatcher
│   ├── mcp/
│   │   ├── client.js          # stdio + HTTP MCP transports
│   │   └── manager.js         # server lifecycle, tool discovery, status
│   ├── storage/
│   │   ├── paths.js           # ~/.fast-code layout
│   │   ├── config.js          # config + API key persistence
│   │   ├── cache.js           # 12h model metadata cache
│   │   └── sessions.js        # save, list, resume, delete sessions
│   ├── tools/
│   │   ├── ignore.js          # pure-JS .gitignore & glob matcher
│   │   ├── fs.js              # read, write, edit, ls, glob, grep + diff generation
│   │   ├── bash.js            # shell runner with timeout & abort
│   │   ├── media.js           # image / GIF reading for multimodal models
│   │   └── index.js           # tool schemas & permission gate
│   ├── tui/
│   │   ├── app.js             # main controller & event loop
│   │   ├── screen.js          # alternate screen + synchronized frames
│   │   ├── keys.js            # raw-mode keyboard & bracketed-paste parser
│   │   ├── theme.js           # dark palette & ASCII mascot
│   │   ├── components.js      # header, welcome card, transcript, permission dock
│   │   ├── input.js           # multiline composer + slash popup
│   │   ├── overlay-base.js    # centered modal compositor
│   │   ├── wizard-modal.js    # provider wizard + connection test
│   │   ├── models-modal.js    # searchable model picker
│   │   ├── sessions-modal.js  # sessions manager
│   │   ├── mcp-modal.js       # MCP server panel
│   │   ├── compact-modal.js   # compact progress
│   │   └── info-modal.js      # /meta and /help
│   └── utils/
│       ├── format.js          # ANSI-safe wrapping, truncation, token/price format
│       ├── markdown.js        # line-level ANSI markdown renderer
│       └── diff.js            # unified colored diff builder
├── .editorconfig
├── .gitattributes
├── .gitignore
├── CONTRIBUTING.md
├── LICENSE
├── SECURITY.md
└── package.json
```

> `src/agent/`, `src/cli/`, `src/config/`, and `src/ui/` are the earlier prototype used by `src/cli/repl.js`. The active TUI/CLI path is the one documented above.

---

## ⚙️ Configuration

Everything lives in `~/.fast-code`:

| Path | Purpose |
|---|---|
| `config.json` | Active provider/model, API keys, permission mode, MCP servers |
| `sessions/` | Saved conversations, grouped per project directory |
| `sessions-index.json` | Session index used by the picker |
| `models-cache.json` | Cached `/models` metadata (12h TTL) |
| `compile-cache/` | V8 compile cache for faster startup |

Useful config fields: `permissionMode` (`ask` · `auto-edit` · `yolo`), `agentMode` (`plan` · `build`), `defaultModels`, `providerOverrides`, `customProviders`, `mcpServers`.

---

## 🧠 System prompt and project memory

fast-code reads your instruction files on **every turn**, so editing them takes effect immediately — no restart needed.

### `SYSTEM.md` — the operator system prompt

The first file found is injected as the real system prompt, ahead of the built-in rules, and takes precedence over them. The hidden project path is preferred; legacy root files remain supported:

1. `.fast-code/SYSTEM.md` in the working directory
2. `SYSTEM.md` in the working directory (legacy)
3. The same two paths in parent directories, nearest first
4. `~/.fast-code/SYSTEM.md` (global fallback)

The whole file is sent, with **no character limit** — nothing is truncated, ever.

### Project instructions and permanent memory

Instructions are reloaded from disk for each user turn and injected in ancestor-to-project order, with more specific project files later in the prompt. Legacy root paths remain readable; new agent-owned files go in `.fast-code/`:

- `.fast-code/AGENTS.md` and `.fast-code/MEMORY.md` (preferred project files)
- `AGENTS.md`, `CLAUDE.md`, `MEMORY.md`, and `.fast-code.md` (legacy root paths)
- `~/.fast-code/AGENTS.md` and `~/.fast-code/MEMORY.md` (global context)

`manage_memory` reads and edits the project `.fast-code/MEMORY.md`; notes are loaded automatically on later turns. `/init` creates `.fast-code/AGENTS.md`.

### Checking what got loaded

Run `/memory` in the TUI — it reloads from disk and prints every path with its character count. The header also shows `mem:N` and a `SYS` badge when a `SYSTEM.md` is active.

---

## 📦 Command output

`bash` starts in the current project directory by default, matching file tools; pass `cwd` only to select another directory. The agent receives the full absolute working-directory path in its system prompt. It returns up to **50,000 characters** of stdout/stderr directly to the model.

If a command produces more than that, the complete output (stdout + stderr + exit code) is written to a temporary file under `<tmp>/fast-code/output/`, and the transcript receives a preview plus the exact file path so you can open it with `read_file` or `bash`. Nothing is lost.

---

## 🧩 Custom model IDs

Some providers expose models through `/models` that their API accepts but does not advertise. fast-code lets you register them per provider:

- **Ctrl+P** → model picker → `Ctrl+N`, or run **`/model add`**
- Type the **Model ID** exactly as the API expects it
- **Ctrl+F** pulls metadata from models.dev / OpenRouter / the provider catalog
- Or set **context tokens** and **max output** manually
- Enter saves the override and activates the model

Saved overrides live in `~/.fast-code/config.json` under `customModels` and always win over catalog metadata:

```json
{
  "customModels": {
    "openrouter": {
      "vendor/model:exacto": {
        "contextLength": 128000,
        "maxOutputTokens": 16384,
        "reasoning": true
      }
    }
  }
}
```

Custom models show a `[custom]` badge in the picker. `Ctrl+D` inside the form removes an override.

---

## 🧠 Thinking levels

`/thinking` opens a wizard with the levels the active model actually supports:

| Provider | Levels |
|---|---|
| Anthropic | Off · Light (~2k) · Medium (~8k) · Deep (~16k) · Max (model ceiling) via `budget_tokens` |
| Gemini | Auto · Off (0) · Light (1k) · Medium (8k) · Deep (24k/32k) via `thinkingBudget` |
| OpenAI o-series / GPT-5 | Auto · Minimal · Low · Medium · High via `reasoning_effort` |
| OpenRouter reasoning models | Auto · Low · Medium · High via `reasoning.effort` |
| NVIDIA NIM / vLLM | Nemotron (`enable_thinking`), Qwen3, GLM, Kimi, MiniMax, DeepSeek V3/V4 via `chat_template_kwargs` |
| Always-on reasoners (R1, QwQ) | Always on (no level control) |

Detection uses provider metadata first and a built-in family map second, so models like **Nemotron 3.5 Super VL** are recognized even when NVIDIA's `/models` endpoint omits the reasoning flag. If a model is still missed, register it with `/model add` and set `Reasoning: yes`.

Select a level and press Enter — it is saved per provider/model in `config.thinkingLevels` and sent on every request. Press `d` inside the wizard to toggle whether thinking blocks are displayed (`/thinking display` also works).

---

## 🔒 Security

- fast-code runs **local tools on your machine** — `bash` included. Review commands before approving them, and only use `--yolo` in sandboxes or throwaway containers.
- API keys are stored in `~/.fast-code/config.json` (or read from environment variables). The file is never part of this repository.
- MCP servers run with your user privileges. Only add servers you trust.
- Never commit `.env`, config dumps, or session files.

See [`SECURITY.md`](SECURITY.md) for the full policy and how to report issues privately.

---

## 🤝 Contributing

Issues, ideas, and pull requests are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first, then open an issue using one of the templates.

```bash
git checkout -b feat/my-improvement
npm run check
git commit -m "feat: my improvement"
```

---

## 📄 License

Released under the **MIT License** — see [`LICENSE`](LICENSE).

<div align="center">

Built for people who want their agent to start before they finish blinking ⚡

</div>
