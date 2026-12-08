import { spawn } from 'node:child_process';
import os from 'node:os';
import { resolveSafePath } from './fs.js';

const MAX_JOB_OUTPUT = 300_000;
const MAX_JOB_TIMEOUT_MS = 6 * 60 * 60 * 1000;
let nextJobId = 1;

function terminate(child, signalName) {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signalName);
    else child.kill(signalName);
  } catch {
    try { child.kill(signalName); } catch {}
  }
}

export class BackgroundJobManager {
  constructor() {
    this.jobs = new Map();
  }

  start({ command, cwd, timeoutMs = 300_000, owner = 'main', onUpdate } = {}) {
    if (!command) throw new Error('command is required');
    const safeCwd = resolveSafePath(os.homedir(), cwd || os.homedir());
    const effectiveTimeout = Math.min(MAX_JOB_TIMEOUT_MS, Math.max(1000, Number(timeoutMs) || 300_000));
    const id = `cmd-${Date.now().toString(36)}-${(nextJobId++).toString(36)}`;
    const job = {
      id,
      command: String(command),
      cwd: safeCwd,
      owner,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      exitCode: null,
      output: '',
      truncated: false,
      child: null,
      promise: null,
    };
    const child = spawn(String(command), {
      shell: true,
      cwd: safeCwd,
      detached: process.platform !== 'win32',
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    job.child = child;
    const append = (stream, chunk) => {
      const prefix = stream === 'stderr' ? '[stderr] ' : '';
      const piece = prefix + chunk.toString('utf8');
      if (job.output.length + piece.length > MAX_JOB_OUTPUT) {
        job.output += piece.slice(0, Math.max(0, MAX_JOB_OUTPUT - job.output.length));
        job.truncated = true;
      } else {
        job.output += piece;
      }
      onUpdate?.(this.summarize(job));
    };
    child.stdout.on('data', (chunk) => append('stdout', chunk));
    child.stderr.on('data', (chunk) => append('stderr', chunk));
    const timeout = setTimeout(() => {
      if (job.status === 'running') {
        job.timedOut = true;
        terminate(child, 'SIGTERM');
        const force = setTimeout(() => terminate(child, 'SIGKILL'), 1000);
        force.unref();
      }
    }, effectiveTimeout);
    timeout.unref();

    job.promise = new Promise((resolve) => {
      child.once('error', (error) => {
        clearTimeout(timeout);
        job.status = 'failed';
        job.error = error.message;
        job.finishedAt = Date.now();
        job.child = null;
        onUpdate?.(this.summarize(job));
        resolve(this.summarize(job));
      });
      child.once('close', (code, signal) => {
        clearTimeout(timeout);
        job.exitCode = code;
        job.status = job.cancelled ? 'cancelled' : job.timedOut ? 'timed_out' : code === 0 ? 'completed' : 'failed';
        job.signal = signal || null;
        job.finishedAt = Date.now();
        job.child = null;
        onUpdate?.(this.summarize(job));
        resolve(this.summarize(job));
      });
    });
    this.jobs.set(id, job);
    this.prune();
    onUpdate?.(this.summarize(job));
    return { output: `Started background command ${id} (owner: ${owner}). Use wait_command, command_status, or stop_command to manage it.`, isError: false, jobId: id };
  }

  prune() {
    const completed = [...this.jobs.values()].filter((job) => job.status !== 'running').sort((a, b) => a.finishedAt - b.finishedAt);
    while (this.jobs.size > 100 && completed.length) this.jobs.delete(completed.shift().id);
  }

  summarize(job, { maxOutput = 12_000 } = {}) {
    const elapsedMs = (job.finishedAt || Date.now()) - job.startedAt;
    const output = job.output.length > maxOutput ? `${job.output.slice(-maxOutput)}\n[Earlier output omitted]` : job.output;
    return {
      id: job.id,
      command: job.command,
      cwd: job.cwd,
      owner: job.owner,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      elapsedMs,
      exitCode: job.exitCode,
      signal: job.signal || null,
      timedOut: Boolean(job.timedOut),
      truncated: job.truncated,
      error: job.error || null,
      output,
    };
  }

  list() {
    return [...this.jobs.values()].map((job) => this.summarize(job));
  }

  canAccess(job, owner) {
    return owner === 'main' || job.owner === owner;
  }

  async wait(id, timeoutMs = 30_000, owner = 'main') {
    const job = this.jobs.get(id);
    if (!job || !this.canAccess(job, owner)) return { output: `Unknown command job: ${id}`, isError: true };
    const limit = Math.min(300_000, Math.max(0, Number(timeoutMs) || 30_000));
    if (job.status === 'running' && limit > 0) {
      let timer;
      await Promise.race([
        job.promise,
        new Promise((resolve) => { timer = setTimeout(resolve, limit); }),
      ]);
      clearTimeout(timer);
    }
    const summary = this.summarize(job);
    const output = summary.status === 'running'
      ? `Command ${id} is still running after ${limit}ms.\n${summary.output}`
      : `Command ${id}: ${summary.status} (exit ${summary.exitCode ?? 'unknown'}).\n${summary.output || '(no output)'}`;
    return { output, isError: ['failed', 'timed_out', 'cancelled'].includes(summary.status), job: summary };
  }

  status(id, owner = 'main') {
    if (id) {
      const job = this.jobs.get(id);
      return job && this.canAccess(job, owner) ? this.summarize(job) : null;
    }
    return this.list().filter((item) => owner === 'main' || item.owner === owner);
  }

  stop(id, owner = 'main') {
    const job = this.jobs.get(id);
    if (!job || !this.canAccess(job, owner)) return { output: `Unknown command job: ${id}`, isError: true };
    if (job.status !== 'running' || !job.child) return { output: `Command ${id} is already ${job.status}.`, isError: false };
    job.cancelled = true;
    terminate(job.child, 'SIGTERM');
    const child = job.child;
    const force = setTimeout(() => terminate(child, 'SIGKILL'), 1000);
    force.unref();
    return { output: `Sent stop signal to background command ${id}.`, isError: false };
  }
}
