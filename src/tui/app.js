import { runAgentTurn, summarizeToolArgs } from '../core/agent.js';
import { applyWorkPlanAction } from '../core/work-plan.js';
import { toolReadImage } from '../tools/media.js';
import { findPathCompletions } from './path-completion.js';
import { refreshProjectContext } from '../core/memory.js';
import { getModelMetadata } from '../providers/metadata.js';
import { hasAnyConfiguredProvider, resolveApiKey, resolveProvider } from '../providers/registry.js';
import { saveConfig } from '../storage/config.js';
import { createSessionRecord, listSessions, saveSession } from '../storage/sessions.js';
import { CompactModal } from './compact-modal.js';
import {
  renderHeaderBar,
  renderPermissionBar,
  renderTranscript,
  renderWelcomeLines,
} from './components.js';
import { buildHelpModal, buildMetaModal } from './info-modal.js';
import { ComposerState, renderComposerBox, renderPathCompletionPopup, renderSlashPopup } from './input.js';
import { parseKeySequence } from './keys.js';
import { McpModal } from './mcp-modal.js';
import { ModelsPickerModal } from './models-modal.js';
import { CustomModelModal } from './custom-model-modal.js';
import { ThinkingModal } from './thinking-modal.js';
import { TuiScreen } from './screen.js';
import { SessionsModal } from './sessions-modal.js';
import { AgentsModal } from './agents-modal.js';
import { ConnectWizardModal } from './wizard-modal.js';

export function buildTranscriptFromMessages(messages) {
  const items = [];
  for (const m of messages || []) {
    if (m.role === 'user') {
      items.push({ type: 'user', text: m.content });
    } else if (m.role === 'assistant') {
      if (m.content || m.thinking) {
        items.push({
          type: 'assistant',
          text: m.content || '',
          thinking: m.thinking || '',
          thinkingChars: (m.thinking || '').length,
          usageLine: '',
        });
      }
      for (const tc of m.toolCalls || []) {
        items.push({
          type: 'tool',
          id: tc.id,
          name: tc.name,
          summary: summarizeToolArgs(tc.name, tc.args),
          command: tc.name === 'bash' ? String(tc.args?.command ?? '') : '',
          path: tc.args?.path || '',
          expanded: false,
          status: 'ok',
          resultLine: 'completed',
        });
      }
    } else if (m.role === 'tool') {
      const match = [...items].reverse().find((x) => x.type === 'tool' && x.id === m.toolCallId);
      if (match) {
        match.status = m.isError ? 'error' : 'ok';
        match.detailText = String(m.content || '').slice(0, 8_000);
        match.resultLine = match.detailText.split('\n')[0];
        if (Array.isArray(m.diffLines)) match.diffLines = m.diffLines;
      }
    }
  }
  return items;
}

export const TRANSCRIPT_CHUNK = 60; // messages per load window (fast resume on long chats)

function splitCommandTokens(text) {
  return String(text || '').match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+/g)?.map((token) => {
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
      return token.slice(1, -1).replace(/\\([\\"'])/g, '$1');
    }
    return token;
  }) || [];
}

function parseImageAttachmentCommand(argument) {
  const separator = argument.indexOf('--');
  const pathText = separator >= 0 ? argument.slice(0, separator).trim() : argument;
  const prompt = separator >= 0 ? argument.slice(separator + 2).trim() : '';
  const tokens = splitCommandTokens(pathText);
  const imagePattern = /\.(?:png|jpe?g|webp|gif|svg)$/i;
  const paths = [];
  let promptText = prompt;
  if (separator >= 0) {
    paths.push(...tokens);
  } else {
    while (tokens.length && imagePattern.test(tokens[0])) paths.push(tokens.shift());
    promptText = tokens.join(' ').trim();
  }
  return { paths, prompt: promptText };
}

export class TuiApp {
  constructor(state, { startupMs, sessionCount = 0 } = {}) {
    this.state = state;
    this.startupMs = startupMs || 0;
    this.sessionCount = sessionCount;
    this.screen = new TuiScreen();
    this.composer = new ComposerState();
    this.pathCompletion = null;
    this.loadedFrom = 0;
    this.lastMaxScroll = undefined;
    this.toolClickRows = new Map();
    this.transcriptViewport = null;
    this.refreshTranscriptFromMessages();
    this.activeModal = null;
    this.pendingPermission = null;
    this.busyState = null;
    this.turnPromise = null;
    this.messageQueue = [];
    this.tick = 0;
    this.animTimer = null;
    this.exitResolver = null;
    this._renderPending = false;
  }

  refreshTranscriptFromMessages() {
    const msgs = this.state.messages || [];
    this.loadedFrom = Math.max(0, msgs.length - TRANSCRIPT_CHUNK);
    this.transcript = buildTranscriptFromMessages(msgs.slice(this.loadedFrom));
    this.scrollOffset = 0;
  }

  // Prepend older messages when the user scrolls up to the top of what is loaded
  loadOlderChunk() {
    if (!this.loadedFrom || this.loadedFrom <= 0) return false;
    const from = Math.max(0, this.loadedFrom - TRANSCRIPT_CHUNK);
    const older = buildTranscriptFromMessages(this.state.messages.slice(from, this.loadedFrom));
    this.transcript = [...older, ...this.transcript];
    this.loadedFrom = from;
    return true;
  }

  maybeLoadOlder() {
    if (this.lastMaxScroll !== undefined && this.scrollOffset >= this.lastMaxScroll - 1) {
      if (this.loadOlderChunk()) this.scrollOffset += 1;
    }
  }

  applyPathCompletion() {
    const completion = this.pathCompletion;
    if (!completion?.matches.length) return;
    const match = completion.matches[completion.index];
    const quoted = completion.quoteChar;
    const replacement = `${quoted}${match.value}${match.isDirectory ? '' : `${quoted} `}`;
    const sourceText = completion.sourceText;
    const suffix = sourceText.slice(completion.sourceCursor);
    this.composer.text = `${sourceText.slice(0, completion.tokenStart)}${replacement}${suffix}`;
    this.composer.cursor = completion.tokenStart + replacement.length;
    completion.appliedText = this.composer.text;
    completion.appliedCursor = this.composer.cursor;
    this.scheduleRender();
  }

  async start() {
    this.screen.onResize = () => this.render();
    this.screen.onKeyData = (buf) => {
      this.handleRawInput(buf).catch((err) => {
        this.pushNotice('error', err.message);
      });
    };

    this.screen.enter();
    this.startAnimLoop();

    if (!hasAnyConfiguredProvider(this.state.config)) {
      this.activeModal = new ConnectWizardModal(this);
    }

    // Sync MCP servers (Exa, Parallel, custom) silently in background on startup
    this.state.mcpManager?.syncFromConfig(this.state.config).then(() => {
      this.scheduleRender();
    }).catch(() => {});

    this.render();

    return new Promise((resolve) => {
      this.exitResolver = resolve;
    });
  }

  shutdown() {
    if (this.animTimer) clearInterval(this.animTimer);
    this.state.mcpManager?.closeAll();
    this.screen.leave();
    this.exitResolver?.();
  }

  startAnimLoop() {
    this.animTimer = setInterval(() => {
      if (
        this.busyState ||
        this.activeModal?.step === 'testing' ||
        this.activeModal?.loading ||
        this.activeModal?.running
      ) {
        this.tick++;
        this.render();
      }
    }, 80);
  }

  scheduleRender() {
    if (this._renderPending) return;
    this._renderPending = true;
    queueMicrotask(() => {
      this._renderPending = false;
      this.render();
    });
  }

  pushNotice(level, text) {
    this.transcript.push({ type: 'notice', level, text });
    this.scrollOffset = 0;
    this.scheduleRender();
  }

  async applyProviderAndModel(providerId, modelId, metaObj = null) {
    const next = resolveProvider(providerId, this.state.config);
    if (!next) return;
    this.state.provider = next;
    this.state.model = modelId || next.defaultModel;
    this.state.config.activeProvider = next.id;
    this.state.config.activeModel = this.state.model;
    this.state.config.defaultModels[next.id] = this.state.model;
    this.state.config.setupCompleted = true;
    this.state.meta =
      metaObj || (await getModelMetadata(next, this.state.model, resolveApiKey(next, this.state.config), this.state.config));
    await saveConfig(this.state.config);
    this.pushNotice('ok', `Connected ${next.label} · ${this.state.model}`);
  }

  async setAgentMode(mode) {
    const next = mode === 'plan' ? 'plan' : 'build';
    this.state.agentMode = next;
    this.state.config.agentMode = next;
    await saveConfig(this.state.config);
    this.pushNotice(
      'info',
      next === 'plan'
        ? 'Switched to PLAN mode (read-only planning directly in chat).'
        : 'Switched to BUILD mode (full edit/bash tools enabled).'
    );
  }

  async startNewSession() {
    this.state.session = createSessionRecord({
      cwd: this.state.cwd,
      providerId: this.state.provider.id,
      model: this.state.model,
    });
    this.state.messages = [];
    this.state.usage = this.state.session.usage;
    this.state.workPlan = null;
    this.state.subagentProfile = null;
    this.state.nextSubagentProfile = null;
    this.transcript = [];
    this.loadedFrom = 0;
    this.scrollOffset = 0;
    const all = await listSessions(50);
    this.sessionCount = all.length;
    this.render();
  }

  async resumeSession(session) {
    this.state.session = session;
    this.state.messages = session.messages || [];
    this.state.usage = session.usage || { inputTokens: 0, outputTokens: 0, costUsd: 0, turns: 0 };
    this.state.workPlan = session.workPlan || null;
    this.state.subagentProfile = session.subagentProfile || null;
    this.state.nextSubagentProfile = null;
    if (session.providerId && resolveProvider(session.providerId, this.state.config)) {
      this.state.provider = resolveProvider(session.providerId, this.state.config);
      this.state.model = session.model || this.state.provider.defaultModel;
      this.state.meta = await getModelMetadata(
        this.state.provider,
        this.state.model,
        resolveApiKey(this.state.provider, this.state.config),
        this.state.config
      );
    }
    this.refreshTranscriptFromMessages();
    this.pushNotice('ok', `Resumed session "${session.title}"`);
  }

  async handleRawInput(buf) {
    const events = parseKeySequence(buf);
    for (const ev of events) {
      await this.handleKeyEvent(ev);
    }
    this.render();
  }

  async handleKeyEvent(ev) {
    // 1. Permission prompt intercepts keys first
    if (this.pendingPermission) {
      if (ev.name === 'y' || ev.name === 'enter' || (ev.name === 'text' && ev.text.toLowerCase() === 'y')) {
        this.resolvePermission('yes');
      } else if (ev.name === 'a' || (ev.name === 'text' && ev.text.toLowerCase() === 'a')) {
        this.resolvePermission('always');
      } else if ((ev.name === 'g' || (ev.name === 'text' && ev.text.toLowerCase() === 'g')) && this.pendingPermission.allowGoal) {
        this.resolvePermission('goal');
      } else if (ev.name === 'n' || ev.name === 'escape' || (ev.name === 'text' && ev.text.toLowerCase() === 'n')) {
        this.resolvePermission('no');
      } else if (ev.ctrl && ev.name === 'c') {
        this.resolvePermission('no');
        this.state.abortController?.abort();
      }
      return;
    }

    // 2. Active modal intercepts keys
    if (this.activeModal) {
      if (ev.ctrl && ev.name === 'c') {
        this.activeModal = null;
        return;
      }
      const res = await this.activeModal.handleKey(ev);
      if (res === 'close') this.activeModal = null;
      return;
    }

    // Click any row in a tool card to expand/collapse its command, output, or file diff.
    if (ev.name === 'mouseclick') {
      const viewport = this.transcriptViewport;
      if (viewport) {
        const lineIndex = viewport.startIdx + ev.row - viewport.headerLines - 1;
        const tool = this.toolClickRows.get(lineIndex);
        if (tool) {
          tool.expanded = !tool.expanded;
          this.scrollOffset = 0;
          this.scheduleRender();
        }
      }
      return;
    }

    // 3. Esc or Ctrl+C interrupts active generation!
    if (ev.name === 'escape' && this.busyState) {
      this.state.abortController?.abort();
      return;
    }
    if (ev.ctrl && ev.name === 'c') {
      if (this.busyState) {
        this.state.abortController?.abort();
      } else {
        this.shutdown();
      }
      return;
    }

    // 4. Global shortcuts
    if (ev.ctrl && ev.name === 'k') {
      this.activeModal = new ConnectWizardModal(this);
      return;
    }
    if (ev.ctrl && ev.name === 'p') {
      this.activeModal = new ModelsPickerModal(this);
      return;
    }
    if (ev.ctrl && ev.name === 'r') {
      this.activeModal = new SessionsModal(this);
      return;
    }
    if (ev.ctrl && ev.name === 't') {
      this.state.config.showThinking = !this.state.config.showThinking;
      await saveConfig(this.state.config);
      return;
    }
    if (ev.ctrl && ev.name === 'l') {
      this.scrollOffset = 0;
      return;
    }

    // 5. Transcript scrolling (Mouse wheel, PgUp/PgDn, Shift/Ctrl/Alt + Up/Down)
    if (ev.name === 'wheelup') {
      this.scrollOffset += 3;
      this.maybeLoadOlder();
      return;
    }
    if (ev.name === 'wheeldown') {
      this.scrollOffset = Math.max(0, this.scrollOffset - 3);
      return;
    }
    if (ev.name === 'pageup') {
      this.scrollOffset += Math.max(4, Math.floor(this.screen.height * 0.5));
      this.maybeLoadOlder();
      return;
    }
    if (ev.name === 'pagedown') {
      this.scrollOffset = Math.max(0, this.scrollOffset - Math.max(4, Math.floor(this.screen.height * 0.5)));
      return;
    }
    if ((ev.name === 'up' && (ev.shift || ev.ctrl || ev.alt)) || (ev.name === 'up' && !this.composer.text && !this.composer.history.length)) {
      this.scrollOffset += 3;
      return;
    }
    if ((ev.name === 'down' && (ev.shift || ev.ctrl || ev.alt)) || (ev.name === 'down' && !this.composer.text && !this.composer.history.length)) {
      this.scrollOffset = Math.max(0, this.scrollOffset - 3);
      return;
    }

    // 6. Slash popup navigation when typing `/`
    const slashHits = this.composer.getSlashSuggestions();
    if (slashHits.length > 0) {
      if (ev.name === 'up') {
        this.composer.slashIdx = (this.composer.slashIdx - 1 + slashHits.length) % slashHits.length;
        return;
      }
      if (ev.name === 'down') {
        this.composer.slashIdx = (this.composer.slashIdx + 1) % slashHits.length;
        return;
      }
      if (ev.name === 'tab') {
        const picked = slashHits[Math.min(this.composer.slashIdx, slashHits.length - 1)];
        this.composer.text = picked.cmd + ' ';
        this.composer.cursor = this.composer.text.length;
        this.pathCompletion = null;
        return;
      }
    }

    if (this.pathCompletion?.matches.length && this.pathCompletion.appliedText === this.composer.text && this.pathCompletion.appliedCursor === this.composer.cursor && ['up', 'down'].includes(ev.name)) {
      const delta = ev.name === 'down' ? 1 : -1;
      this.pathCompletion.index = (this.pathCompletion.index + delta + this.pathCompletion.matches.length) % this.pathCompletion.matches.length;
      this.applyPathCompletion();
      return;
    }
    if (ev.name === 'tab' && this.composer.text) {
      const cached = this.pathCompletion;
      if (cached?.matches.length && cached.appliedText === this.composer.text && cached.appliedCursor === this.composer.cursor) {
        cached.index = (cached.index + 1) % cached.matches.length;
        this.applyPathCompletion();
        return;
      }
      const result = await findPathCompletions(this.composer.text, this.composer.cursor, this.state.cwd);
      if (result.matches.length) {
        this.pathCompletion = { ...result, index: 0, sourceText: this.composer.text, sourceCursor: this.composer.cursor };
        this.applyPathCompletion();
      }
      return;
    }

    // Tab (when composer is empty) toggles Plan / Build mode
    if (ev.name === 'tab' && !this.composer.text && !this.busyState) {
      await this.setAgentMode(this.state.agentMode === 'plan' ? 'build' : 'plan');
      return;
    }

    // 7. Composer editing & paste pill
    if (ev.name === 'paste') {
      this.composer.insertPaste(ev.text);
      return;
    }
    if (ev.name === 'enter' && ev.alt) {
      this.composer.insert('\n');
      return;
    }
    if (ev.name === 'enter') {
      if (slashHits.length > 0 && !this.composer.text.includes(' ')) {
        const picked = slashHits[Math.min(this.composer.slashIdx, slashHits.length - 1)];
        if (picked && this.composer.text !== picked.cmd) {
          this.composer.text = picked.cmd;
          this.composer.cursor = picked.cmd.length;
        }
      }
      const { display, expanded } = this.composer.submit();
      if (!expanded.trim()) return;
      await this.handleSubmittedInput(expanded.trim(), display.trim());
      return;
    }
    if (ev.name === 'backspace') {
      this.composer.backspace();
      return;
    }
    if (ev.name === 'delete') {
      this.composer.del();
      return;
    }
    if (ev.name === 'left') {
      this.composer.moveLeft();
      return;
    }
    if (ev.name === 'right') {
      this.composer.moveRight();
      return;
    }
    if (ev.name === 'backspace' && ev.alt) {
      this.composer.deleteWordBack();
      return;
    }
    if (ev.ctrl && ev.name === 'w') {
      this.composer.deleteWordBack();
      return;
    }
    if (ev.name === 'left' && (ev.alt || ev.ctrl)) {
      this.composer.moveWordLeft();
      return;
    }
    if (ev.name === 'right' && (ev.alt || ev.ctrl)) {
      this.composer.moveWordRight();
      return;
    }
    if (ev.name === 'home' || (ev.ctrl && ev.name === 'a')) {
      this.composer.moveHome();
      return;
    }
    if (ev.name === 'end' || (ev.ctrl && ev.name === 'e')) {
      this.composer.moveEnd();
      return;
    }
    if (ev.ctrl && ev.name === 'w') {
      this.composer.deleteWordBack();
      return;
    }
    if (ev.ctrl && ev.name === 'u') {
      this.composer.clear();
      return;
    }
    if (ev.name === 'up' && !this.composer.text.includes('\n')) {
      this.composer.historyPrev();
      return;
    }
    if (ev.name === 'down' && !this.composer.text.includes('\n')) {
      this.composer.historyNext();
      return;
    }
    if (ev.name === 'text') {
      if (ev.text.includes('\n') && ev.text.split('\n').length >= 3) {
        this.composer.insertPaste(ev.text);
      } else {
        this.composer.insert(ev.text);
      }
    }
  }

  resolvePermission(decision) {
    const p = this.pendingPermission;
    this.pendingPermission = null;
    p?.resolve(decision);
    this.scheduleRender();
  }

  async handleSubmittedInput(expandedText, displayText = expandedText, queuedView = null, attachments = [], goalAutoApprove = null) {
    if (expandedText.startsWith('/')) {
      await this.handleSlashCommand(expandedText);
      return;
    }
    if (this.turnPromise || this.busyState) {
      const view = queuedView || { type: 'user', text: displayText, queued: true };
      view.queued = true;
      if (!queuedView) this.transcript.push(view);
      const queuePosition = this.messageQueue.length + 1;
      this.messageQueue.push({ expandedText, displayText, view, attachments, goalAutoApprove });
      this.pushNotice('info', `Message queued (#${queuePosition}); it will run after the current turn.`);
      this.scheduleRender();
      return;
    }

    const userView = queuedView || { type: 'user', text: displayText };
    userView.queued = false;
    if (!queuedView) this.transcript.push(userView);
    this.scrollOffset = 0;
    this.busyState = { label: 'Thinking', detail: this.state.agentMode.toUpperCase(), startedAt: Date.now() };
    this.render();

    let activeToolView = null;
    if (goalAutoApprove) this.state.goalAutoApprovePending = goalAutoApprove;

    const turn = runAgentTurn(this.state, expandedText, {
      attachments,
      onStatus: (label, detail) => {
        if (label) this.busyState = { label, detail, startedAt: Date.now() };
        this.scheduleRender();
      },
      onAssistantStart: () => {
        const view = { type: 'assistant', text: '', thinking: '', thinkingChars: 0, usageLine: '' };
        this.transcript.push(view);
        return view;
      },
      onAssistantThinking: (view, chunk) => {
        if (!view) return;
        view.thinking += chunk;
        view.thinkingChars += chunk.length;
        if (this.busyState) {
          this.busyState.label = 'Reasoning';
          this.busyState.detail = `${view.thinkingChars} chars`;
        }
        this.scheduleRender();
      },
      onAssistantText: (view, chunk) => {
        if (!view) return;
        view.text += chunk;
        if (this.busyState) {
          this.busyState.label = 'Streaming';
          this.busyState.detail = '';
        }
        this.scheduleRender();
      },
      onAssistantDone: (view, usageLine) => {
        if (view && usageLine) view.usageLine = usageLine;
        this.scheduleRender();
      },
      onToolStart: (tc, summary) => {
        const tv = {
          type: 'tool',
          id: tc.id,
          name: tc.name,
          summary,
          command: tc.name === 'bash' ? String(tc.args?.command ?? '') : '',
          path: tc.args?.path || '',
          expanded: false,
          status: 'running',
          resultLine: '',
          detailText: '',
          substeps: [],
          startedAt: Date.now(),
        };
        activeToolView = tv;
        this.transcript.push(tv);
        this.scheduleRender();
        return tv;
      },
      onSubagentStep: (role, toolName, summary) => {
        if (activeToolView) {
          activeToolView.substeps.push(`[${role}] ${toolName}(${summary})`);
          this.scheduleRender();
        }
      },
      onSubagentStart: () => this.scheduleRender(),
      onSubagentUpdate: () => this.scheduleRender(),
      onSubagentMessage: (item) => {
        this.pushNotice(item.urgent ? 'warn' : 'info', `Message from ${item.from}: ${item.message}`);
        this.scheduleRender();
      },
      onWorkPlanUpdate: (plan, action) => {
        if (plan && ['create', 'pause', 'resume', 'complete', 'cancel', 'checkpoint'].includes(action)) {
          const done = plan.tasks.filter((task) => task.status === 'completed').length;
          this.pushNotice(action === 'complete' ? 'ok' : action === 'pause' || action === 'cancel' ? 'warn' : 'info', `Work plan ${action}: ${done}/${plan.tasks.length} tasks verified.`);
        }
        this.scheduleRender();
      },
      onToolDone: (tv, res) => {
        if (tv) {
          tv.status = res.isError ? 'error' : 'ok';
          tv.durationMs = Date.now() - (tv.startedAt || Date.now());
          tv.detailText = String(res.output || '').slice(0, 8_000);
          tv.resultLine = tv.detailText.split('\n')[0];
          if (res.diffLines) tv.diffLines = res.diffLines;
        }
        if (activeToolView === tv) activeToolView = null;
        this.scheduleRender();
      },
      onNotice: (level, msg) => this.pushNotice(level, msg),
      askPermission: (tc, summary) =>
        new Promise((resolve) => {
          this.pendingPermission = {
            toolName: tc.name,
            preview: summary,
            allowGoal: Boolean(this.state.workPlan?.status === 'active' || this.state.goalAutoApprovePending),
            resolve,
          };
          this.scheduleRender();
        }),
    });
    this.turnPromise = turn;
    turn.finally(() => {
      if (this.turnPromise !== turn) return;
      this.turnPromise = null;
      this.busyState = null;
      this.pendingPermission = null;
      const next = this.messageQueue.shift();
      if (next) {
        next.view.queued = false;
        this.handleSubmittedInput(next.expandedText, next.displayText, next.view, next.attachments, next.goalAutoApprove);
      } else {
        this.scheduleRender();
      }
    });
  }

  async handleSlashCommand(line) {
    const [rawCmd, ...rest] = line.split(/\s+/);
    const cmd = rawCmd.toLowerCase();
    const arg = rest.join(' ').trim();

    switch (cmd) {
      case '/exit':
      case '/quit':
        this.shutdown();
        return;

      case '/new':
      case '/clear':
        await this.startNewSession();
        this.pushNotice('ok', 'Started a new session.');
        return;

      case '/mode': {
        const target = arg.toLowerCase();
        if (target === 'plan' || target === 'build') {
          await this.setAgentMode(target);
        } else {
          await this.setAgentMode(this.state.agentMode === 'plan' ? 'build' : 'plan');
        }
        return;
      }

      case '/mcp':
        this.activeModal = new McpModal(this);
        return;

      case '/connect':
      case '/provider':
        this.activeModal = new ConnectWizardModal(this);
        return;

      case '/model':
      case '/models':
        if (arg === 'add' || arg === 'custom') {
          this.activeModal = new CustomModelModal(this, { modelId: '' });
        } else if (arg && !arg.includes('--refresh')) {
          await this.applyProviderAndModel(this.state.provider.id, arg, null);
        } else {
          this.activeModal = new ModelsPickerModal(this);
        }
        return;

      case '/sessions':
      case '/resume':
        this.activeModal = new SessionsModal(this);
        return;

      case '/agents':
        this.activeModal = new AgentsModal(this);
        return;

      case '/attach':
      case '/image':
      case '/img': {
        const { paths, prompt } = parseImageAttachmentCommand(arg);
        if (paths.length > 8) {
          this.pushNotice('error', 'Please attach at most 8 images per prompt.');
          return;
        }
        if (!paths.length || !prompt) {
          this.pushNotice('info', 'Usage: /attach /path/image.png [/path/another.jpg] -- describe what to do with the image(s)');
          return;
        }
        const attachments = [];
        for (const imagePath of paths) {
          try {
            const image = await toolReadImage({ path: imagePath }, this.state.cwd);
            if (!image.attachments?.length) throw new Error('This image format is not supported for direct image attachments. Use PNG, JPEG, WebP, or GIF.');
            attachments.push(...image.attachments);
          } catch (error) {
            this.pushNotice('error', `Could not attach ${imagePath}: ${error.message}`);
            return;
          }
        }
        const display = `${prompt} · ${paths.join(', ')}`;
        await this.handleSubmittedInput(prompt, display, null, attachments);
        return;
      }

      case '/save':
        if (arg) this.state.session.title = arg;
        await saveSession(this.state.session);
        this.pushNotice('ok', `Saved session "${this.state.session.title}" (${this.state.session.id})`);
        return;

      case '/goal':
      case '/work': {
        let action = arg.toLowerCase();
        const isGoalCommand = cmd === '/goal';
        const allowAllCommand = isGoalCommand && (action === 'allow-all' || action.startsWith('allow-all '));
        const goalFromAllowAll = allowAllCommand ? arg.slice('allow-all'.length).trim() : '';
        const requireApprovalCommand = isGoalCommand && ['confirm', 'ask'].includes(action);
        if (action === 'clear') action = 'cancel';
        if (isGoalCommand && this.state.workPlan && ['active', 'paused', 'blocked'].includes(this.state.workPlan.status) && (allowAllCommand || requireApprovalCommand)) {
          this.state.workPlan.allowAllTools = allowAllCommand;
          this.state.session.workPlan = this.state.workPlan;
          await saveSession(this.state.session);
          this.pushNotice(allowAllCommand ? 'warn' : 'info', allowAllCommand
            ? 'All tools are authorized for this work plan only. Use /goal confirm to restore per-tool approvals.'
            : 'Per-tool approval is required again for this work plan.');
          return;
        }
        const directGoal = isGoalCommand && action && !['status', 'pause', 'resume', 'cancel', 'clear', 'start', 'allow-all', 'confirm', 'ask'].includes(action) && !action.startsWith('start ') && !action.startsWith('allow-all ');
        if (allowAllCommand || directGoal || action === 'start' || action.startsWith('start ')) {
          if (allowAllCommand && !goalFromAllowAll && !['active', 'paused', 'blocked'].includes(this.state.workPlan?.status)) {
            this.pushNotice('info', 'Usage: /goal allow-all <objective>. This grants tools only to the goal started by this command.');
            return;
          }
          if (this.state.workPlan && ['active', 'paused', 'blocked'].includes(this.state.workPlan.status)) {
            this.pushNotice('warn', `A work plan is already ${this.state.workPlan.status}. Use /work resume or /work cancel first.`);
            return;
          }
          const explicitGoal = allowAllCommand ? goalFromAllowAll : directGoal ? arg : arg.slice('start'.length).trim();
          const previousGoal = [...this.state.messages].reverse().find((message) => message.role === 'user' && message.content && !String(message.content).startsWith('[Compacted') && !String(message.content).startsWith('The work plan is still active') && !String(message.content).startsWith('Subagent update(s)'))?.content;
          const goal = explicitGoal || previousGoal;
          if (!goal) {
            this.pushNotice('info', 'Usage: /work start [goal]. If omitted, I will use the latest user request in this session.');
            return;
          }
          this.handleSubmittedInput(`Start a durable long-running work plan for this goal: ${goal}\nFirst call manage_work action=create with a thorough task list and concrete acceptance criteria for every task. For games/apps, include distinct implementation, polish, and actual launch/playtest verification tasks. Build the complete requested experience, run it, test its main flows, inspect quality, fix issues, and iterate. Record concrete test commands or observed playtest outcomes in checkpoints; do not stop at basic file creation or claim success without verification.`, `Start work plan: ${String(goal).slice(0, 120)}`, null, [], allowAllCommand ? 'enabled' : 'offer');
          return;
        }
        if (!this.state.workPlan) {
          this.pushNotice('info', 'No durable work plan in this session. Ask for a substantial multi-step goal; fast-code will create one with checkpoints.');
          return;
        }
        if (action === 'pause' || action === 'cancel' || action === 'resume') {
          const result = applyWorkPlanAction(this.state.workPlan, { action, reason: action === 'pause' ? 'Paused by the user via /work pause.' : action === 'cancel' ? 'Cancelled by the user via /work cancel.' : '' });
          if (result.isError) {
            this.pushNotice('warn', result.output);
            return;
          }
          this.state.workPlan = result.plan;
          this.state.session.workPlan = result.plan;
          if (action !== 'resume') this.state.abortController?.abort(new Error(`Work plan ${action}d by user`));
          await saveSession(this.state.session);
          this.pushNotice(action === 'resume' ? 'ok' : 'warn', result.output);
          if (action === 'resume') this.handleSubmittedInput('Continue the active durable work plan from its latest checkpoint. Verify the task ledger and proceed with the next unfinished task.');
          return;
        }
        const plan = this.state.workPlan;
        const completed = plan.tasks.filter((task) => task.status === 'completed').length;
        const current = plan.tasks.find((task) => task.status === 'in_progress');
        const approval = plan.allowAllTools ? 'all tools allowed for this goal' : `per-tool approvals (${this.state.config.permissionMode})`;
        this.pushNotice(plan.status === 'active' ? 'info' : 'ok', `Work plan ${plan.status}: ${completed}/${plan.tasks.length} tasks verified · ${current ? `current: ${current.title}` : 'no task in progress'} · ${approval}${plan.latestCheckpoint?.summary ? ` · checkpoint: ${plan.latestCheckpoint.summary}` : ''}. Use /goal allow-all or /goal confirm; /work [pause|resume|cancel].`);
        return;
      }

      case '/meta':
        this.activeModal = buildMetaModal(this.state);
        return;

      case '/help':
        this.activeModal = buildHelpModal();
        return;

      case '/thinking':
        if (arg === 'display' || arg === 'on' || arg === 'off') {
          if (arg === 'on') this.state.config.showThinking = true;
          else if (arg === 'off') this.state.config.showThinking = false;
          else this.state.config.showThinking = !this.state.config.showThinking;
          await saveConfig(this.state.config);
          this.pushNotice('info', `Thinking display: ${this.state.config.showThinking ? 'expanded' : 'compact'}`);
        } else {
          this.activeModal = new ThinkingModal(this);
        }
        return;

      case '/permissions': {
        const modes = ['strict', 'ask', 'auto-edit', 'yolo'];
        if (modes.includes(arg)) {
          this.state.config.permissionMode = arg;
          await saveConfig(this.state.config);
          this.pushNotice('ok', `Permission mode: ${arg}`);
        } else {
          this.pushNotice('info', `Current permission mode: ${this.state.config.permissionMode}. Usage: /permissions [strict | ask | auto-edit | yolo]`);
        }
        return;
      }

      case '/memory': {
        await refreshProjectContext(this.state).catch(() => {});
        const parts = [];
        if (this.state.systemMd) {
          parts.push(`SYSTEM.md (${this.state.systemMd.path}, ${this.state.systemMd.size} chars)`);
        }
        for (const m of this.state.memoryFiles) {
          parts.push(`${m.name} (${m.path}, ${m.size} chars)`);
        }
        if (!parts.length) {
          this.pushNotice('info', 'No project instruction or memory files found. Run /init to generate .fast-code/AGENTS.md.');
        } else {
          this.pushNotice('ok', `Reloaded instructions: ${parts.join(' · ')}`);
        }
        return;
      }

      case '/compact':
        this.activeModal = new CompactModal(this);
        return;

      case '/init':
        await this.handleSubmittedInput(
          'Explore this repository with ls/glob/read_file and create a concise, accurate .fast-code/AGENTS.md documenting stack, folder structure, build/test commands, and conventions. Create the .fast-code directory if needed.'
        );
        return;

      default:
        this.pushNotice('warn', `Unknown command "${cmd}". Type /help or / for commands.`);
    }
  }

  render() {
    if (!this.screen.active) return;
    const W = this.screen.width;
    const H = this.screen.height;
    this.toolClickRows = new Map();

    const mcpCount = this.state.mcpManager?.tools.length || 0;

    const headerLines = renderHeaderBar({
      width: W,
      provider: this.state.provider,
      model: this.state.model,
      meta: this.state.meta,
      cwd: this.state.cwd,
      gitInfo: this.state.gitInfo,
      session: this.state.session,
      usage: this.state.usage,
      permissionMode: this.state.config.permissionMode,
      agentMode: this.state.agentMode,
      memoryCount: this.state.memoryFiles.length,
      hasSystemMd: Boolean(this.state.systemMd),
      mcpCount,
    });

    const permissionLines = this.pendingPermission
      ? renderPermissionBar({ pending: this.pendingPermission, width: W })
      : [];

    const slashPopup = !this.activeModal && !this.pendingPermission ? renderSlashPopup(this.composer, W) : [];
    const pathPopup = !this.activeModal && !this.pendingPermission && this.pathCompletion?.appliedText === this.composer.text && this.pathCompletion.appliedCursor === this.composer.cursor
      ? renderPathCompletionPopup(this.pathCompletion.matches, this.pathCompletion.index, W)
      : [];

    const { boxLines: composerLines, cursorRowOffset, cursorCol } = renderComposerBox({
      composer: this.composer,
      width: W,
      busy: Boolean(this.busyState),
      queueCount: this.messageQueue.length,
      agentMode: this.state.agentMode,
    });

    const bottomDock = [...permissionLines, ...slashPopup, ...pathPopup, ...composerLines];
    const bodyHeight = Math.max(4, H - headerLines.length - bottomDock.length);

    const hasKey = !this.state.provider.requiresKey || Boolean(resolveApiKey(this.state.provider, this.state.config));
    const allBodyLines =
      this.transcript.length === 0 && !this.busyState
        ? renderWelcomeLines({
            width: W,
            provider: this.state.provider,
            model: this.state.model,
            meta: this.state.meta,
            hasKey,
            startupMs: this.startupMs,
            sessionCount: this.sessionCount,
            agentMode: this.state.agentMode,
            mcpCount,
            usage: this.state.usage,
          })
        : renderTranscript({
            items: this.transcript,
            width: W,
            showThinking: this.state.config.showThinking,
            busyState: this.busyState,
            tick: this.tick,
            onToolRow: (lineIndex, item) => this.toolClickRows.set(lineIndex, item),
          });

    const maxScroll = Math.max(0, allBodyLines.length - bodyHeight);
    this.lastMaxScroll = maxScroll;
    this.scrollOffset = Math.min(this.scrollOffset, maxScroll);
    const endIdx = allBodyLines.length - this.scrollOffset;
    const startIdx = Math.max(0, endIdx - bodyHeight);
    this.transcriptViewport = { headerLines: headerLines.length, startIdx };
    const visibleBody = allBodyLines.slice(startIdx, endIdx);

    while (visibleBody.length < bodyHeight) {
      visibleBody.push('');
    }

    let frame = [...headerLines, ...visibleBody, ...bottomDock];
    let cursorPos = null;

    if (this.activeModal) {
      frame = this.activeModal.render(frame, W, H, this.tick);
    } else if (!this.pendingPermission) {
      const composerStartRow = headerLines.length + visibleBody.length + permissionLines.length + slashPopup.length;
      cursorPos = {
        row: composerStartRow + cursorRowOffset + 1,
        col: Math.min(W - 2, cursorCol),
      };
    }

    this.screen.flushFrame(frame, cursorPos);
  }
}
