import { c, EMBLEM_LINES, paint, SPINNER_COLORS, SPINNER_FRAMES } from './theme.js';
import {
  formatModelPricing,
  formatTokens,
  padRightAnsi,
  shortenHome,
  truncateAnsi,
  visibleLength,
  wrapText,
} from '../utils/format.js';
import { renderMarkdownLines } from '../utils/markdown.js';

export function renderBox({ title = '', rightTitle = '', lines = [], width, borderColor = c.border, titleColor = c.brand }) {
  const w = Math.max(20, width);
  const innerW = w - 4;

  const titlePart = title ? ` ${paint(titleColor + c.bold, title)} ` : '';
  const rightPart = rightTitle ? ` ${paint(c.muted, rightTitle)} ` : '';
  const used = visibleLength(titlePart) + visibleLength(rightPart);
  const fill = Math.max(1, w - 3 - used);
  const top =
    paint(borderColor, '╭─') +
    titlePart +
    paint(borderColor, '─'.repeat(fill)) +
    rightPart +
    paint(borderColor, '╮');

  const body = lines.map((ln) => {
    const padded = padRightAnsi(ln, innerW);
    return `${paint(borderColor, '│')} ${padded} ${paint(borderColor, '│')}`;
  });

  const bottom = paint(borderColor, `╰${'─'.repeat(w - 2)}╯`);
  return [top, ...body, bottom];
}

export function renderContextMeter(contextTokens, totalTokens, ctxLimit, barWidth = 8) {
  const ctxUsed = contextTokens || 0;
  const tot = totalTokens || 0;
  if (!ctxLimit) {
    return `${paint(c.text, formatTokens(ctxUsed))}${paint(c.muted, '/?')} ${paint(c.subtle, '·')} ${paint(c.muted, `tot ${formatTokens(tot)}`)}`;
  }
  const ratio = Math.min(1, Math.max(0, ctxUsed / ctxLimit));
  const pct = Math.round(ratio * 100);
  const filled = Math.round(ratio * barWidth);
  const barColor = pct >= 85 ? c.err : pct >= 60 ? c.warn : c.ok;
  const bar = paint(barColor, '█'.repeat(filled)) + paint(c.subtle, '░'.repeat(barWidth - filled));
  return `${bar} ${paint(c.text, `${pct}%`)} ${paint(c.muted, `${formatTokens(ctxUsed)}/${formatTokens(ctxLimit)}`)} ${paint(c.subtle, '·')} ${paint(c.muted, `tot ${formatTokens(tot)}`)}`;
}

export function renderHeaderBar({
  width,
  provider,
  model,
  meta,
  cwd,
  gitInfo,
  session,
  usage,
  permissionMode,
  agentMode,
  memoryCount,
  hasSystemMd,
  mcpCount,
  daemonWarm,
}) {
  const ctxUsed = usage?.contextTokens || 0;
  const totalTok = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);
  const ctxMeter = renderContextMeter(ctxUsed, totalTok, meta?.contextLength, 8);
  const costLabel = usage?.costUsd > 0 ? `  │  ${paint(c.ok, `$${usage.costUsd.toFixed(4)}`)}` : '';
  const priceLabel = meta?.pricing ? paint(c.muted, ` ${formatModelPricing(meta.pricing)}`) : '';

  const modeBadge =
    agentMode === 'plan'
      ? paint(c.violet + c.bold, '[PLAN]')
      : paint(c.brand + c.bold, '[BUILD]');

  const line1Left =
    ` ${paint(c.brand + c.bold, '⚡ FAST-CODE')} ${modeBadge}` +
    paint(c.subtle, '  │  ') +
    paint(c.accent, provider.label) +
    paint(c.muted, ' · ') +
    paint(c.bright + c.bold, model) +
    priceLabel;

  const line1Right = `${paint(c.muted, 'ctx ')}${ctxMeter}${costLabel} `;
  const gap1 = Math.max(1, width - visibleLength(line1Left) - visibleLength(line1Right));
  const row1 = paint(c.surface, truncateAnsi(line1Left + ' '.repeat(gap1) + line1Right, width));

  const gitStr = gitInfo ? paint(c.violet, ` (${gitInfo.branch}${gitInfo.dirtyCount ? ` · ${gitInfo.dirtyCount}*` : ''})`) : '';
  const badges = [];
  if (daemonWarm) badges.push('bg:warm');
  if (hasSystemMd) badges.push('SYSTEM.md');
  if (memoryCount) badges.push(`mem:${memoryCount}`);
  if (mcpCount) badges.push(`mcp:${mcpCount}`);
  const badgeStr = badges.length ? paint(c.muted, `  │  ${badges.join(' · ')}`) : '';

  const sessTitle = session?.title ? truncateAnsi(session.title, 30) : 'New session';
  const permColor =
    permissionMode === 'yolo'
      ? c.err
      : permissionMode === 'strict'
        ? c.violet
        : permissionMode === 'auto-edit'
          ? c.warn
          : c.ok;

  const line2Left =
    ` ${paint(c.accent, shortenHome(cwd))}${gitStr}` +
    paint(c.subtle, '  │  ') +
    paint(c.muted, 'chat: ') +
    paint(c.text, sessTitle) +
    badgeStr;
  const line2Right = `${paint(c.muted, 'perm: ')}${paint(permColor + c.bold, permissionMode)} `;
  const gap2 = Math.max(1, width - visibleLength(line2Left) - visibleLength(line2Right));
  const row2 = truncateAnsi(line2Left + ' '.repeat(gap2) + line2Right, width);

  const divider = paint(c.border, '─'.repeat(width));
  return [row1, row2, divider];
}

export function renderWelcomeLines({
  width,
  provider,
  model,
  meta,
  hasKey,
  startupMs,
  sessionCount,
  agentMode,
  mcpCount,
  usage,
  daemonWarm,
}) {
  const boxW = Math.min(width - 4, 86);
  const innerW = boxW - 4;
  const lines = [];

  const daemonTag = daemonWarm ? ' · daemon warm' : '';
  lines.push(paint(c.brandBright + c.bold, EMBLEM_LINES[0]));
  lines.push(paint(c.brand, EMBLEM_LINES[1]) + paint(c.muted, `   v0.2.0 · pure JS · ${startupMs}ms${daemonTag}`));
  lines.push('');
  lines.push(paint(c.border, '─'.repeat(innerW)));

  const statusDot = hasKey ? paint(c.ok, '● connected') : paint(c.warn, '○ API key needed (Ctrl+K)');
  const ctxUsed = usage?.contextTokens || 0;
  const totalTok = (usage?.inputTokens || 0) + (usage?.outputTokens || 0);
  const ctxMeter = renderContextMeter(ctxUsed, totalTok, meta?.contextLength, 10);
  const pricingStr = meta?.pricing ? formatModelPricing(meta.pricing, ' /1M') : 'n/a';
  const modeStr =
    agentMode === 'plan'
      ? paint(c.violet + c.bold, 'PLAN (architect in chat)')
      : paint(c.ok + c.bold, 'BUILD (implement & execute)');

  lines.push(truncateAnsi(`  ${paint(c.muted, 'Provider: ')} ${paint(c.accent + c.bold, provider.label)}  ${statusDot}   ${paint(c.muted, 'MCP:')} ${paint(c.text, `${mcpCount} active`)}`, innerW));
  lines.push(truncateAnsi(`  ${paint(c.muted, 'Model:    ')} ${paint(c.bright + c.bold, model)}   ${paint(c.muted, `(${pricingStr})`)}`, innerW));
  lines.push(truncateAnsi(`  ${paint(c.muted, 'Context:  ')} ${ctxMeter}   ${paint(c.muted, 'Saves:')} ${sessionCount}`, innerW));
  lines.push(truncateAnsi(`  ${paint(c.muted, 'Mode:     ')} ${modeStr} ${paint(c.muted, '(Tab to switch)')}`, innerW));

  lines.push(paint(c.border, '─'.repeat(innerW)));
  lines.push(
    truncateAnsi(
      `  ${paint(c.accent, 'Ctrl+K')} Connect   ${paint(c.accent, 'Ctrl+P')} Models   ${paint(c.accent, 'Ctrl+R')} Sessions   ${paint(c.accent, '/mcp')} Web/MCP   ${paint(c.accent, '/new')} New`,
      innerW
    )
  );
  lines.push(
    truncateAnsi(
      `  ${paint(c.accent, 'Tab')}    Plan/Build ${paint(c.accent, 'Esc')}    Interrupt ${paint(c.accent, '/compact')} Compact  ${paint(c.accent, '/help')} Commands`,
      innerW
    )
  );

  const box = renderBox({
    title: '⚡ FAST-CODE',
    rightTitle: 'Terminal Coding Agent',
    lines,
    width: boxW,
    borderColor: c.borderActive,
    titleColor: c.brandBright,
  });

  const leftPad = ' '.repeat(Math.max(0, Math.floor((width - boxW) / 2)));
  return ['', ...box.map((l) => leftPad + l), ''];
}

function toolActionLabel(item) {
  if (item.name === 'bash') return 'COMMAND';
  if (item.name === 'edit_file' || item.name === 'edit') return 'EDIT FILE';
  if (item.name === 'write_file' || item.name === 'write') {
    return /^Created\b/i.test(item.detailText || '') ? 'NEW FILE' : 'WRITE FILE';
  }
  return String(item.name || 'TOOL').replace(/_/g, ' ').toUpperCase();
}

function limitedLines(lines, limit) {
  if (lines.length <= limit) return lines;
  return [...lines.slice(0, limit), paint(c.muted, `  … ${lines.length - limit} more lines`)];
}

function renderToolCard(item, width, tick) {
  const isRunning = item.status === 'running';
  const isError = item.status === 'error';
  const statusColor = isRunning ? c.accent : isError ? c.err : c.ok;
  const statusIcon = isRunning
    ? paint(SPINNER_COLORS[tick % SPINNER_COLORS.length], SPINNER_FRAMES[tick % SPINNER_FRAMES.length])
    : paint(statusColor, isError ? '✕' : '✓');
  const elapsed = item.durationMs != null ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : '';
  const title = `${statusIcon} ${paint(c.bold, toolActionLabel(item))}${paint(statusColor, isRunning ? ' · RUNNING' : isError ? ' · FAILED' : ` · DONE${elapsed}`)}`;
  const rightTitle = item.expanded ? '▴ click to close' : '▾ click to expand';
  const innerW = Math.max(18, width - 4);
  const lines = [];

  if (!item.expanded) {
    const preview = item.summary || item.resultLine || '(no details)';
    lines.push(paint(c.text, preview));
  } else {
    if (item.path) lines.push(`${paint(c.muted, 'FILE')}  ${paint(c.accent, item.path)}`);

    if (item.command) {
      lines.push(paint(c.violet + c.bold, 'COMMAND'));
      const commandLines = item.command.replace(/\t/g, '  ').split('\n').flatMap((line) => wrapText(line, innerW - 3));
      lines.push(...limitedLines(commandLines.map((line, index) => `${index === 0 ? paint(c.violet, '$ ') : '  '}${paint(c.text, line)}`), 10));
      if (item.detailText) {
        lines.push(paint(c.muted + c.bold, 'OUTPUT'));
        const outputLines = item.detailText.split('\n').flatMap((line) => wrapText(line, innerW - 2));
        lines.push(...limitedLines(outputLines.map((line) => `  ${paint(c.muted, line)}`), 12));
      }
    } else if (item.diffLines?.length) {
      lines.push(paint(c.muted + c.bold, 'CHANGES'));
      lines.push(...item.diffLines);
    } else if (item.detailText) {
      const detailLines = item.detailText.split('\n').flatMap((line) => wrapText(line, innerW - 2));
      lines.push(...limitedLines(detailLines.map((line) => `  ${paint(c.text, line)}`), 12));
    } else {
      lines.push(paint(c.muted, item.resultLine || 'No details available.'));
    }
  }

  return renderBox({
    title,
    rightTitle,
    lines,
    width,
    borderColor: item.status === 'running' ? c.accent : item.status === 'error' ? c.err : c.borderActive,
    titleColor: item.status === 'error' ? c.err : c.accent,
  });
}

function providerMessage(value, depth = 0) {
  if (depth > 5 || value == null) return '';
  if (typeof value === 'string') {
    try { return providerMessage(JSON.parse(value), depth + 1); } catch { return value; }
  }
  if (Array.isArray(value)) return value.map((entry) => providerMessage(entry, depth + 1)).filter(Boolean).join('; ');
  if (typeof value !== 'object') return '';
  for (const key of ['message', 'detail', 'error_description', 'description']) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim();
  }
  for (const key of ['error', 'errors', 'details', 'cause', 'response', 'data']) {
    if (value[key] != null) {
      const nested = providerMessage(value[key], depth + 1);
      if (nested) return nested;
    }
  }
  return '';
}

function renderErrorCard(message, width) {
  const raw = String(message || 'Unknown error').trim();
  const lower = raw.toLowerCase();
  const title = /429|rate.?limit|too many requests/.test(lower)
    ? 'Request limit reached'
    : /timeout|timed out|deadline exceeded/.test(lower)
      ? 'Request timed out'
      : /401|403|unauthori[sz]ed|api key|authentication/.test(lower)
        ? 'Authentication or permission failed'
        : /network|fetch failed|econn|socket/.test(lower)
          ? 'Connection problem'
          : 'Something went wrong';
  const cleaned = raw
    .replace(/^Error in [^:]+:\s*/i, '')
    .replace(/^\s*(?:✕\s*)?Error:\s*/i, '')
    .replace(/^\s*\[[^\]]+\]\s*/i, '');
  const httpMatch = cleaned.match(/^(.*?\bHTTP\s+\d{3})\s*:\s*([\s\S]*)$/i);
  let detailText = cleaned;
  if (httpMatch) {
    const humanMessage = providerMessage(httpMatch[2]);
    if (humanMessage) detailText = `${httpMatch[1]}: ${humanMessage}`;
  } else {
    const humanMessage = providerMessage(cleaned);
    if (humanMessage) detailText = humanMessage;
  }
  const details = wrapText(detailText, Math.max(18, width - 10)).slice(0, 5);
  const hint = /429|rate.?limit|too many requests/.test(lower)
    ? 'Wait a moment, then retry.'
    : /401|403|unauthori[sz]ed|api key|authentication/.test(lower)
      ? 'Check the provider and API key settings.'
      : /timeout|network|fetch failed|econn|socket/.test(lower)
        ? 'Check your connection and try again.'
        : 'Review the details and try a different approach.';
  return renderBox({
    title: `✕ ${title}`,
    rightTitle: 'ERROR',
    lines: [...details.map((line) => paint(c.text, line)), '', paint(c.muted, `Tip: ${hint}`)],
    width: Math.max(24, width),
    borderColor: c.err,
    titleColor: c.err,
  });
}

export function renderTranscript({ items, width, showThinking, busyState, tick, onToolRow }) {
  const out = [];
  const contentW = Math.max(24, width - 4);

  for (const item of items) {
    if (item.type === 'user') {
      const wrapped = wrapText(item.text, contentW - 3);
      out.push('');
      wrapped.forEach((ln, idx) => {
        const prefix = idx === 0
          ? item.queued ? paint(c.warn + c.bold, ' ◷ QUEUED ❯ ') : paint(c.brand + c.bold, ' ❯ ')
          : '   ';
        out.push(paint(c.userBg, padRightAnsi(`${prefix}${paint(c.bright, ln)}`, width)));
      });
    } else if (item.type === 'assistant') {
      out.push('');
      if (item.thinkingChars > 0) {
        if (showThinking && item.thinking) {
          out.push(` ${paint(c.violet, '💭 Thinking')} ${paint(c.muted, `(${item.thinkingChars} chars)`)}`);
          const tLines = wrapText(item.thinking.slice(-900), contentW - 4);
          for (const tl of tLines) {
            out.push(`   ${paint(c.border, '│')} ${paint(c.muted + c.italic, tl)}`);
          }
        } else {
          out.push(` ${paint(c.muted, `💭 Thought (${item.thinkingChars} chars · Ctrl+T to inspect)`)}`);
        }
      }
      if (item.text) {
        const mdLines = renderMarkdownLines(item.text, contentW);
        mdLines.forEach((ln, idx) => {
          const prefix = idx === 0 ? paint(c.brand, ' ✦ ') : '   ';
          out.push(`${prefix}${ln}`);
        });
      }
      if (item.usageLine) {
        out.push(`   ${paint(c.muted, item.usageLine)}`);
      }
    } else if (item.type === 'tool') {
      out.push('');
      const card = renderToolCard(item, contentW, tick);
      const firstCardLine = out.length;
      out.push(...card);
      for (let i = 0; i < card.length; i++) onToolRow?.(firstCardLine + i, item);
    } else if (item.type === 'notice') {
      if (item.level === 'error') {
        out.push('');
        out.push(...renderErrorCard(item.text, contentW));
      } else {
        const col = item.level === 'warn' ? c.warn : item.level === 'ok' ? c.ok : c.accent;
        for (const ln of wrapText(item.text, contentW)) {
          out.push(` ${paint(col, item.level === 'warn' ? '⚠' : item.level === 'ok' ? '✓' : 'ℹ')} ${paint(c.text, ln)}`);
        }
      }
    }
  }

  if (busyState) {
    const frame = SPINNER_FRAMES[tick % SPINNER_FRAMES.length];
    const col = SPINNER_COLORS[Math.floor(tick / 2) % SPINNER_COLORS.length];
    const elapsed = ((Date.now() - busyState.startedAt) / 1000).toFixed(1);
    const sub = busyState.detail ? ` ${paint(c.muted, busyState.detail)}` : '';
    out.push('');
    out.push(
      ` ${paint(col + c.bold, frame)} ${paint(c.bright, busyState.label)}${sub} ${paint(c.muted, `(${elapsed}s · Esc / Ctrl+C to interrupt)`)}`
    );
  }

  return out;
}

export function renderPermissionBar({ pending, width }) {
  const preview = pending.preview || '';
  const lines = [
    truncateAnsi(`${paint(c.warn + c.bold, 'Allow')} ${paint(c.accent + c.bold, pending.toolName)} ${paint(c.text, preview)}`, width - 6),
    truncateAnsi(`${paint(c.ok + c.bold, '[y] Yes')}   ${paint(c.accent + c.bold, '[a] Always (session)')}${pending.allowGoal ? `   ${paint(c.brand + c.bold, '[g] Goal: allow all')}` : ''}   ${paint(c.err + c.bold, '[n] No / Esc')}`, width - 6),
  ];
  return renderBox({
    title: 'Permission Required',
    lines,
    width,
    borderColor: c.warn,
    titleColor: c.warn,
  });
}
