import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { sanitizeProxyEnvironment } from "./stealthEgress.js";

export type ProcessRunStatus = "completed" | "timed_out" | "cancelled" | "unavailable" | "failed";

export interface ProcessArtifact {
  path: string;
  sha256: string;
  sizeBytes: number;
  totalBytes: number;
  truncated: boolean;
}

export interface BoundedProcessOptions {
  executable: string;
  argv: readonly string[];
  artifactDirectory: string;
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  killGraceMs?: number;
  signal?: AbortSignal;
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  stdin?: string | Uint8Array;
}

export interface BoundedProcessResult {
  id: string;
  status: ProcessRunStatus;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  stdout: ProcessArtifact;
  stderr: ProcessArtifact;
  error?: string;
}

interface Sink {
  path: string;
  stream: fs.WriteStream;
  hash: ReturnType<typeof createHash>;
  sizeBytes: number;
  totalBytes: number;
  truncated: boolean;
}

function validateOptions(options: BoundedProcessOptions): void {
  if (typeof options.executable !== "string" || !options.executable.trim() || options.executable.includes("\0") || /[\r\n]/.test(options.executable)) {
    throw new Error("Executable must be a non-empty single-line path or name.");
  }
  if (options.argv.some(argument => typeof argument !== "string" || argument.includes("\0") || /[\r\n]/.test(argument))) {
    throw new Error("Arguments must be NUL-free single-line strings.");
  }
  for (const [name, value] of [["timeoutMs", options.timeoutMs], ["maxStdoutBytes", options.maxStdoutBytes], ["maxStderrBytes", options.maxStderrBytes]] as const) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a non-negative safe integer.`);
  }
}

function createSink(filePath: string): Sink {
  return {
    path: filePath,
    stream: fs.createWriteStream(filePath, { flags: "wx", mode: 0o600 }),
    hash: createHash("sha256"),
    sizeBytes: 0,
    totalBytes: 0,
    truncated: false,
  };
}

function consume(sink: Sink, chunk: Buffer, limit: number): void {
  sink.totalBytes += chunk.length;
  const remaining = Math.max(0, limit - sink.sizeBytes);
  const kept = chunk.subarray(0, remaining);
  if (kept.length) {
    sink.stream.write(kept);
    sink.hash.update(kept);
    sink.sizeBytes += kept.length;
  }
  if (kept.length < chunk.length) sink.truncated = true;
}

async function closeSink(sink: Sink): Promise<ProcessArtifact> {
  await new Promise<void>((resolve, reject) => {
    sink.stream.once("error", reject);
    sink.stream.end(resolve);
  });
  return {
    path: sink.path,
    sha256: sink.hash.digest("hex"),
    sizeBytes: sink.sizeBytes,
    totalBytes: sink.totalBytes,
    truncated: sink.truncated,
  };
}

export async function runBoundedProcess(options: BoundedProcessOptions): Promise<BoundedProcessResult> {
  validateOptions(options);
  await fsp.mkdir(options.artifactDirectory, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const stdout = createSink(path.join(options.artifactDirectory, `${id}.stdout`));
  const stderr = createSink(path.join(options.artifactDirectory, `${id}.stderr`));
  const started = Date.now();
  const startedAt = new Date(started).toISOString();

  let status: ProcessRunStatus = "completed";
  let error: string | undefined;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let settled = false;
  let forceTimer: NodeJS.Timeout | undefined;

  const child = spawn(options.executable, [...options.argv], {
    shell: false,
    cwd: options.cwd,
    // Network providers must never inherit an operator-shell proxy route. An
    // explicit, validated egress binding is applied separately by the runtime.
    env: sanitizeProxyEnvironment(options.env ?? process.env),
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });

  const childStdout = child.stdout;
  const childStderr = child.stderr;
  if (!childStdout || !childStderr) throw new Error("Provider process did not expose piped stdout/stderr.");

  childStdout.on("data", (chunk: Buffer) => consume(stdout, chunk, options.maxStdoutBytes));
  childStderr.on("data", (chunk: Buffer) => consume(stderr, chunk, options.maxStderrBytes));
  if (options.stdin !== undefined && child.stdin) child.stdin.end(options.stdin);

  const terminate = (): void => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch { child.kill("SIGTERM"); }
    forceTimer = setTimeout(() => {
      try {
        if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { child.kill("SIGKILL"); }
    }, options.killGraceMs ?? 250);
    forceTimer.unref();
  };

  const timeout = setTimeout(() => {
    if (settled) return;
    status = "timed_out";
    terminate();
  }, options.timeoutMs);
  timeout.unref();

  const abort = (): void => {
    if (settled) return;
    status = "cancelled";
    terminate();
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();

  await new Promise<void>(resolve => {
    child.once("error", spawnError => {
      error = spawnError.message;
      status = (spawnError as NodeJS.ErrnoException).code === "ENOENT" ? "unavailable" : "failed";
    });
    child.once("close", (code, signal) => {
      settled = true;
      exitCode = code;
      exitSignal = signal;
      if (status === "completed" && code !== 0) status = "failed";
      resolve();
    });
  });

  clearTimeout(timeout);
  if (forceTimer) clearTimeout(forceTimer);
  options.signal?.removeEventListener("abort", abort);
  const [stdoutArtifact, stderrArtifact] = await Promise.all([closeSink(stdout), closeSink(stderr)]);
  const completed = Date.now();
  return {
    id, status, exitCode, signal: exitSignal,
    startedAt, completedAt: new Date(completed).toISOString(), durationMs: completed - started,
    stdout: stdoutArtifact, stderr: stderrArtifact,
    ...(error ? { error } : {}),
  };
}
