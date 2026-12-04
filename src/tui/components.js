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

export function renderTranscript({ items, width, showThinking, busyState, tick }) {
  const out = [];
  const contentW = Math.max(24, width - 4);

  for (const item of items) {
    if (item.type === 'user') {
      const wrapped = wrapText(item.text, contentW - 3);
      out.push('');
      wrapped.forEach((ln, idx) => {
        const prefix = idx === 0 ? paint(c.brand + c.bold, ' ❯ ') : '   ';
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
      const isRunning = item.status === 'running';
      const icon = isRunning
        ? paint(SPINNER_COLORS[tick % SPINNER_COLORS.length], SPINNER_FRAMES[tick % SPINNER_FRAMES.length])
        : item.status === 'error'
          ? paint(c.err, '✕')
          : paint(c.ok, '●');
      const label = isRunning ? 'executando' : item.status === 'error' ? 'erro' : 'sucesso';
      const labelColor = isRunning ? c.muted : item.status === 'error' ? c.err : c.ok;
      out.push(
        ` ${icon} ${paint(c.accent + c.bold, item.name)} ${paint(labelColor, label)}`
      );
      if (item.command) {
        const innerW = Math.max(20, contentW - 10);
        const MAX_LINES = 4;
        const srcLines = item.command.replace(/\t/g, '  ').split('\n').map((l) => l.replace(/\s+$/g, '')).filter((l, i, a) => l.length || (i > 0 && i < a.length - 1));
        const wrapped = [];
        for (const sl of srcLines) {
          if (!sl.length) { wrapped.push(''); continue; }
          let rest = sl;
          const textW = innerW - 2; // room for the '$ ' / '  ' prefix
          while (rest.length > textW) { wrapped.push(rest.slice(0, textW)); rest = rest.slice(textW); }
          wrapped.push(rest);
        }
        const hidden = wrapped.length > MAX_LINES;
        const shownLines = hidden ? wrapped.slice(0, MAX_LINES) : wrapped;
        const boxW = innerW + 2;
        out.push(` ${paint(c.border, '╭' + '─'.repeat(boxW) + '╮')}`);
        shownLines.forEach((ln, idx) => {
          const prefix = idx === 0 ? paint(c.violet, '$ ') : '  ';
          const body = prefix + paint(c.text, ln);
          const padLen = Math.max(0, innerW - (ln.length + 2));
          out.push(` ${paint(c.border, '│')} ${body}${' '.repeat(padLen)} ${paint(c.border, '│')}`);
        });
        if (hidden) {
          const note = `… +${wrapped.length - MAX_LINES} more lines`;
          out.push(` ${paint(c.border, '│')} ${paint(c.muted, note)}${' '.repeat(Math.max(0, innerW - note.length))} ${paint(c.border, '│')}`);
        }
        out.push(` ${paint(c.border, '╰' + '─'.repeat(boxW) + '╯')}`);
      }
    } else if (item.type === 'notice') {
      const col = item.level === 'error' ? c.err : item.level === 'warn' ? c.warn : item.level === 'ok' ? c.ok : c.accent;
      for (const ln of wrapText(item.text, contentW)) {
        out.push(` ${paint(col, 'ℹ')} ${paint(c.text, ln)}`);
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
    `${paint(c.ok + c.bold, '[y] Yes')}   ${paint(c.accent + c.bold, '[a] Always (session)')}   ${paint(c.err + c.bold, '[n] No / Esc')}`,
  ];
  return renderBox({
    title: 'Permission Required',
    lines,
    width,
    borderColor: c.warn,
    titleColor: c.warn,
  });
}
