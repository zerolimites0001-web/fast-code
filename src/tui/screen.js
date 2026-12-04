// Alternate-screen, raw-mode, synchronized-output TUI screen controller.

export class TuiScreen {
  constructor() {
    this.active = false;
    this.width = process.stdout.columns || 100;
    this.height = process.stdout.rows || 32;
    this.onResize = null;
    this.onKeyData = null;
    this._resizeHandler = () => {
      this.width = process.stdout.columns || 100;
      this.height = process.stdout.rows || 32;
      this.onResize?.(this.width, this.height);
    };
    this._dataHandler = (buf) => {
      this.onKeyData?.(buf);
    };
  }

  enter() {
    if (this.active) return;
    this.active = true;
    this.width = process.stdout.columns || 100;
    this.height = process.stdout.rows || 32;

    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on('data', this._dataHandler);
    process.stdout.on('resize', this._resizeHandler);

    // Alternate screen + bracketed paste + SGR mouse wheel + hide cursor initially
    process.stdout.write('\x1b[?1049h\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[?25l\x1b[2J\x1b[H');
  }

  leave() {
    if (!this.active) return;
    this.active = false;
    process.stdin.removeListener('data', this._dataHandler);
    process.stdout.removeListener('resize', this._resizeHandler);
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
    }
    process.stdin.pause();
    process.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l');
  }

  // Paint full screen frame atomically using synchronized update sequence.
  flushFrame(lines, cursorPos = null) {
    if (!this.active) return;
    const h = this.height;
    const out = ['\x1b[?2026h\x1b[?25l\x1b[H'];
    for (let r = 0; r < h; r++) {
      const line = lines[r] ?? '';
      out.push(`\x1b[${r + 1};1H\x1b[2K${line}`);
    }
    if (cursorPos && cursorPos.row >= 1 && cursorPos.row <= h && cursorPos.col >= 1) {
      out.push(`\x1b[${cursorPos.row};${cursorPos.col}H\x1b[?25h`);
    }
    out.push('\x1b[?2026l');
    process.stdout.write(out.join(''));
  }
}
