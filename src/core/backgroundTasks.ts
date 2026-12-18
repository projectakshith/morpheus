import { spawn, type ChildProcess } from "node:child_process";

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "killed";

export interface BackgroundTaskInfo {
  id: string;
  sessionId: string;
  command: string;
  cwd: string;
  pid?: number;
  status: BackgroundTaskStatus;
  exitCode: number | null;
  startedAt: number;
  endedAt?: number;
  stdout: string;
  stderr: string;
}

interface InternalTask {
  info: BackgroundTaskInfo;
  proc: ChildProcess;
  waiters: Set<() => void>;
}

const MAX_BUFFER_CHARS = 512 * 1024;

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk;
  if (combined.length <= MAX_BUFFER_CHARS) return combined;
  return combined.slice(combined.length - MAX_BUFFER_CHARS);
}

function tailText(text: string, lines: number): string {
  const clean = text.trimEnd();
  if (!clean) return "";
  const all = clean.split("\n");
  return all.slice(-Math.max(1, lines)).join("\n");
}

function terminateProcessTree(proc: ChildProcess): void {
  const pid = proc.pid;
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      return;
    } catch {}
  } else {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {}
  }
  try {
    proc.kill("SIGTERM");
  } catch {}
}

export class BackgroundTaskManager {
  private tasks = new Map<string, InternalTask>();
  private nextId = 1;

  start(opts: { command: string; cwd?: string; sessionId?: string }): BackgroundTaskInfo {
    const id = `bg_${this.nextId++}`;
    const cwd = opts.cwd || process.cwd();
    const sessionId = opts.sessionId || "default";

    const proc = spawn("bash", ["-c", opts.command], {
      detached: process.platform !== "win32",
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        PAGER: "cat",
        TERM: "xterm-256color",
      },
    });

    const info: BackgroundTaskInfo = {
      id,
      sessionId,
      command: opts.command,
      cwd,
      pid: proc.pid,
      status: "running",
      exitCode: null,
      startedAt: Date.now(),
      stdout: "",
      stderr: "",
    };

    const entry: InternalTask = { info, proc, waiters: new Set() };
    this.tasks.set(id, entry);

    const settle = (status: BackgroundTaskStatus, exitCode: number | null) => {
      if (info.status !== "running") return;
      info.status = status;
      info.exitCode = exitCode;
      info.endedAt = Date.now();
      for (const resolve of entry.waiters) resolve();
      entry.waiters.clear();
    };

    proc.stdout?.on("data", (chunk: Buffer) => {
      info.stdout = appendBounded(info.stdout, chunk.toString("utf-8"));
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      info.stderr = appendBounded(info.stderr, chunk.toString("utf-8"));
    });
    proc.on("error", (err) => {
      info.stderr = appendBounded(info.stderr, `\n${err.message}`);
      settle("failed", 1);
    });
    proc.on("close", (code) => {
      if (info.status === "killed") {
        settle("killed", code);
      } else {
        settle(code === 0 ? "completed" : "failed", code);
      }
    });

    return { ...info };
  }

  async waitFor(id: string, ms: number): Promise<BackgroundTaskInfo | null> {
    const entry = this.tasks.get(id);
    if (!entry) return null;
    if (entry.info.status !== "running" || ms <= 0) return { ...entry.info };

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        entry.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      entry.waiters.add(done);
    });

    return { ...entry.info };
  }

  list(sessionId?: string): Array<{
    id: string;
    status: BackgroundTaskStatus;
    pid?: number;
    exitCode: number | null;
    elapsedMs: number;
    command: string;
    lastLine: string;
  }> {
    const now = Date.now();
    const out: Array<{
      id: string;
      status: BackgroundTaskStatus;
      pid?: number;
      exitCode: number | null;
      elapsedMs: number;
      command: string;
      lastLine: string;
    }> = [];

    for (const { info } of this.tasks.values()) {
      if (sessionId && info.sessionId !== sessionId) continue;
      const combined = (info.stdout || info.stderr).trimEnd();
      const lastLine = combined ? combined.split("\n").pop() ?? "" : "";
      out.push({
        id: info.id,
        status: info.status,
        pid: info.pid,
        exitCode: info.exitCode,
        elapsedMs: (info.endedAt ?? now) - info.startedAt,
        command: info.command,
        lastLine,
      });
    }
    return out;
  }

  status(id: string, tailLines = 40): {
    id: string;
    status: BackgroundTaskStatus;
    pid?: number;
    exitCode: number | null;
    elapsedMs: number;
    command: string;
    stdoutTail: string;
    stderrTail: string;
  } | null {
    const entry = this.tasks.get(id);
    if (!entry) return null;
    const { info } = entry;
    return {
      id: info.id,
      status: info.status,
      pid: info.pid,
      exitCode: info.exitCode,
      elapsedMs: (info.endedAt ?? Date.now()) - info.startedAt,
      command: info.command,
      stdoutTail: tailText(info.stdout, tailLines),
      stderrTail: tailText(info.stderr, tailLines),
    };
  }

  sendInput(id: string, input: string): { ok: boolean; error?: string } {
    const entry = this.tasks.get(id);
    if (!entry) return { ok: false, error: `Unknown task '${id}'` };
    if (entry.info.status !== "running") {
      return { ok: false, error: `Task '${id}' is ${entry.info.status}` };
    }
    if (!entry.proc.stdin || entry.proc.stdin.destroyed) {
      return { ok: false, error: `Task '${id}' stdin is closed` };
    }
    entry.proc.stdin.write(input.endsWith("\n") ? input : `${input}\n`);
    return { ok: true };
  }

  kill(id: string): { ok: boolean; error?: string } {
    const entry = this.tasks.get(id);
    if (!entry) return { ok: false, error: `Unknown task '${id}'` };
    if (entry.info.status !== "running") {
      return { ok: true };
    }
    entry.info.status = "killed";
    entry.info.endedAt = Date.now();
    terminateProcessTree(entry.proc);
    for (const resolve of entry.waiters) resolve();
    entry.waiters.clear();
    return { ok: true };
  }

  killSession(sessionId: string): void {
    for (const [id, entry] of this.tasks.entries()) {
      if (entry.info.sessionId === sessionId) {
        if (entry.info.status === "running") {
          this.kill(id);
        }
        this.tasks.delete(id);
      }
    }
  }
}

export const backgroundTasks = new BackgroundTaskManager();
