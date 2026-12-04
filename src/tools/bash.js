import { spawn } from 'node:child_process';
import { resolveSafePath } from './fs.js';

const MAX_OUTPUT_CHARS = 24_000;

export function toolBash(args, cwd, { signal } = {}) {
  const command = args.command;
  if (!command) throw new Error('command is required');

  const execCwd = args.cwd ? resolveSafePath(cwd, args.cwd) : cwd;
  const timeoutMs = Math.min(Number(args.timeout_ms) || 60_000, 300_000);

  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      cwd: execCwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let killedByTimeout = false;
    let killedByAbort = false;

    const timer = setTimeout(() => {
      killedByTimeout = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1500).unref();
    }, timeoutMs);

    const onAbort = () => {
      killedByAbort = true;
      child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_OUTPUT_CHARS * 2) {
        stdout += chunk.toString('utf8');
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_OUTPUT_CHARS * 2) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);

      const combined = [
        stdout ? `STDOUT:\n${truncate(stdout, MAX_OUTPUT_CHARS)}` : '',
        stderr ? `STDERR:\n${truncate(stderr, MAX_OUTPUT_CHARS)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const note = killedByTimeout
        ? `\n[Command timed out after ${timeoutMs}ms]`
        : killedByAbort
          ? '\n[Command aborted]'
          : '';

      const summary = `Exit code: ${code ?? 'null'}${note}${combined ? '\n' + combined : '\n(no output)'}`;
      resolve({ output: summary, isError: code !== 0 });
    });
  });
}

function truncate(str, max) {
  if (str.length <= max) return str;
  const head = str.slice(0, Math.floor(max * 0.65));
  const tail = str.slice(-Math.floor(max * 0.3));
  return `${head}\n... [truncated ${str.length - head.length - tail.length} chars] ...\n${tail}`;
}
