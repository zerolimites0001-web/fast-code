import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveSafePath } from './fs.js';

// Returned command output is capped at 50k chars. Anything larger is written in
// full to a temporary file and the transcript gets the path plus a preview.
const MAX_OUTPUT_CHARS = 50_000;
// Safety valve so a runaway command cannot exhaust memory while we buffer it.
const MAX_CAPTURE_CHARS = 32 * 1024 * 1024;

export function toolBash(args, cwd, { signal } = {}) {
  const command = args.command;
  if (!command) throw new Error('command is required');

  // Keep the shell's default directory independent from the project selected for file tools.
  // A caller can still explicitly run inside the workspace with cwd: "." or another path.
  const execCwd = args.cwd ? resolveSafePath(cwd, args.cwd) : os.homedir();
  const timeoutMs = Math.min(Number(args.timeout_ms) || 60_000, 300_000);

  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      cwd: execCwd,
      detached: process.platform !== 'win32',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let captureOverflow = false;
    let killedByTimeout = false;
    let killedByAbort = false;

    const timer = setTimeout(() => {
      killedByTimeout = true;
      terminate('SIGTERM');
      setTimeout(() => terminate('SIGKILL'), 1500).unref();
    }, timeoutMs);

    const terminate = (signalName) => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signalName);
        else child.kill(signalName);
      } catch {
        try { child.kill(signalName); } catch {}
      }
    };
    const onAbort = () => {
      killedByAbort = true;
      terminate('SIGTERM');
      const forceTimer = setTimeout(() => terminate('SIGKILL'), 1000);
      forceTimer.unref();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    const append = (current, chunk) => {
      if (current.length >= MAX_CAPTURE_CHARS) {
        captureOverflow = true;
        return current;
      }
      return current + chunk.toString('utf8');
    };

    child.stdout.on('data', (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = append(stderr, chunk);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', async (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);

      const note = killedByTimeout
        ? `\n[Command timed out after ${timeoutMs}ms]`
        : killedByAbort
          ? '\n[Command aborted]'
          : '';

      const sections = [];
      if (stdout) sections.push(`STDOUT:\n${stdout}`);
      if (stderr) sections.push(`STDERR:\n${stderr}`);
      if (captureOverflow) {
        sections.push(
          `[Output capture stopped at ${MAX_CAPTURE_CHARS} chars; the process produced more than that]`
        );
      }
      const combined = sections.join('\n\n');

      let body = combined || '(no output)';
      if (combined.length > MAX_OUTPUT_CHARS) {
        const savedPath = await saveOutput(command, code, note, combined).catch(() => null);
        body = [
          truncate(combined, MAX_OUTPUT_CHARS),
          savedPath
            ? `\n[Full output (${combined.length} chars) saved to: ${savedPath}]`
            : '\n[Full output could not be saved to a temp file]',
        ].join('\n');
      }

      const summary = `Exit code: ${code ?? 'null'}${note}\n${body}`;
      resolve({ output: summary, isError: code !== 0 });
    });
  });
}

async function saveOutput(command, code, note, combined) {
  const dir = path.join(os.tmpdir(), 'fast-code', 'output');
  await fs.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = Math.random().toString(36).slice(2, 8);
  const file = path.join(dir, `bash-${stamp}-${rand}.log`);
  const header = `$ ${command}\nExit code: ${code ?? 'null'}${note}\n\n`;
  await fs.writeFile(file, header + combined, 'utf8');
  return file;
}

function truncate(str, max) {
  if (str.length <= max) return str;
  const head = str.slice(0, Math.floor(max * 0.65));
  const tail = str.slice(-Math.floor(max * 0.3));
  return `${head}\n... [truncated ${str.length - head.length - tail.length} chars — full output saved below] ...\n${tail}`;
}
