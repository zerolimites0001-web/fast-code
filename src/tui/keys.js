// Raw-mode keyboard & bracketed-paste parser (zero dependencies).

export function parseKeySequence(buf) {
  const s = buf.toString('utf8');
  const events = [];
  let i = 0;

  while (i < s.length) {
    // Bracketed paste start
    if (s.startsWith('\x1b[200~', i)) {
      const start = i + 6;
      const end = s.indexOf('\x1b[201~', start);
      if (end !== -1) {
        events.push({ name: 'paste', text: s.slice(start, end) });
        i = end + 6;
        continue;
      }
      events.push({ name: 'paste', text: s.slice(start) });
      break;
    }

    if (s[i] === '\x1b') {
      // SGR Mouse events: \x1b[<btn;col;rowM or m
      if (s[i + 1] === '[' && s[i + 2] === '<') {
        const rest = s.slice(i + 3);
        const m = rest.match(/^(\d+);(\d+);(\d+)([Mm])/);
        if (m) {
          const btn = Number(m[1]);
          i += 3 + m[0].length;
          if (btn === 64) events.push({ name: 'wheelup' });
          else if (btn === 65) events.push({ name: 'wheeldown' });
          else if (btn === 0 && m[4] === 'M') {
            events.push({ name: 'mouseclick', col: Number(m[2]), row: Number(m[3]) });
          }
          // Swallow other mouse clicks/releases cleanly so raw CSI never enters input
          continue;
        }
      }
      // CSI sequences
      if (s[i + 1] === '[') {
        const rest = s.slice(i + 2);
        const m = rest.match(/^([0-9;]*)([A-Za-z~])/);
        if (m) {
          const params = m[1];
          const code = m[2];
          i += 2 + m[0].length;
          events.push(mapCsi(params, code));
          continue;
        }
      }
      // SS3 sequences (\x1bOA etc.)
      if (s[i + 1] === 'O' && s[i + 2]) {
        const ch = s[i + 2];
        i += 3;
        if (ch === 'A') events.push({ name: 'up' });
        else if (ch === 'B') events.push({ name: 'down' });
        else if (ch === 'C') events.push({ name: 'right' });
        else if (ch === 'D') events.push({ name: 'left' });
        else if (ch === 'H') events.push({ name: 'home' });
        else if (ch === 'F') events.push({ name: 'end' });
        else events.push({ name: 'escape' });
        continue;
      }
      // Alt+Enter (\x1b\r or \x1b\n) -> newline in composer
      if (s[i + 1] === '\r' || s[i + 1] === '\n') {
        i += 2;
        events.push({ name: 'enter', alt: true });
        continue;
      }
      // Plain Esc
      if (i + 1 === s.length) {
        i += 1;
        events.push({ name: 'escape' });
        continue;
      }
      // Alt+Backspace (ESC DEL / ESC BS) -> delete previous word
      if (s[i + 1] === '\x7f' || s[i + 1] === '\b') {
        i += 2;
        events.push({ name: 'backspace', alt: true });
        continue;
      }
      // Alt+char
      const altChar = s[i + 1];
      i += 2;
      events.push({ name: altChar.toLowerCase(), char: altChar, alt: true });
      continue;
    }

    const code = s.charCodeAt(i);
    if (code === 13 || code === 10) {
      i += 1;
      events.push({ name: 'enter' });
    } else if (code === 9) {
      i += 1;
      events.push({ name: 'tab' });
    } else if (code === 127 || code === 8) {
      i += 1;
      events.push({ name: 'backspace' });
    } else if (code >= 1 && code <= 26) {
      i += 1;
      const letter = String.fromCharCode(code + 96);
      events.push({ name: letter, ctrl: true });
    } else if (code >= 32) {
      // Consume contiguous printable characters for fast paste/typing
      let j = i + 1;
      while (j < s.length && s.charCodeAt(j) >= 32 && s.charCodeAt(j) !== 127 && s[j] !== '\x1b') {
        j++;
      }
      const text = s.slice(i, j);
      i = j;
      events.push({ name: 'text', text });
    } else {
      i += 1;
    }
  }

  return events;
}

function mapCsi(params, code) {
  const shift = params.includes(';2');
  const ctrl = params.includes(';5');
  const alt = params.includes(';3');
  if (code === 'A') return { name: 'up', shift, ctrl, alt };
  if (code === 'B') return { name: 'down', shift, ctrl, alt };
  if (code === 'C') return { name: 'right', shift, ctrl, alt };
  if (code === 'D') return { name: 'left', shift, ctrl, alt };
  if (code === 'H') return { name: 'home', shift, ctrl };
  if (code === 'F') return { name: 'end', shift, ctrl };
  if (code === 'Z') return { name: 'tab', shift: true };
  if (code === '~') {
    const n = params.split(';')[0];
    if (n === '1' || n === '7') return { name: 'home' };
    if (n === '3') return { name: 'delete' };
    if (n === '4' || n === '8') return { name: 'end' };
    if (n === '5') return { name: 'pageup' };
    if (n === '6') return { name: 'pagedown' };
  }
  return { name: 'unknown' };
}
