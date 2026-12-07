import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_AUTOPILOT_POLICY, executeAutopilot, type AutopilotPolicy, type AutopilotStatus } from "./runner";
import { keepAwake, LID_NOTICE } from "./power";
import { acquireClosedLid, setupClosedLid, type PowerLease } from "./closedLid";
import type { PermissionMode } from "../core/types";

const ROOT = path.join(os.homedir(), ".morpheus", "autopilot");
const ACTIVE: AutopilotStatus[] = ["starting", "running"];
const USAGE = `usage: morpheus autopilot [start] "goal" [options]
       morpheus autopilot status [id]
       morpheus autopilot stop [id]

Starts a detached job with guarded tool access. Closing Terminal does not stop it.
Status and stop default to the most recently started job. Progress, checkpoints,
and events.jsonl are saved in ~/.morpheus/autopilot/<id>/.

  -m, --model <id>       model (same default as the interactive CLI)
  --base-url <url>       model endpoint
  --local               use Ollama
  --full-access         explicitly bypass tool approval for this job
  -s, --max-steps <n>    steps per cycle (default 100)
  --max-cycles <n>       continuation cycles (default 12)
  --max-tokens <n>       total weighted token budget (default 1000000)
  --hours <n>            elapsed-time limit (default 8)
  --no-keep-awake        disable macOS sleep prevention
  --closed-lid           explicitly enable the helper (automatic on macOS)
  -h, --help             show this help

${LID_NOTICE}
Jobs do not survive logout, reboot, or force quit. Desktop automation may need
an unlocked graphical session; file, shell, and API work can run with it locked.`;

interface Job {
  id: string;
  goal: string;
  cwd: string;
  model: string;
  baseURL: string;
  isLocal: boolean;
  permissionMode?: PermissionMode;
  policy: AutopilotPolicy;
  hours: number;
  keepAwake: boolean;
  closedLid?: boolean;
}

interface State {
  id: string;
  pid?: number;
  status: AutopilotStatus;
  createdAt: number;
  updatedAt: number;
  cycle: number;
  step?: number;
  lastTool?: string;
  reason?: string;
  response?: string;
  chargedTokens?: number;
  warning?: string;
}

function directory(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error("Invalid autopilot job ID");
  return path.join(ROOT, id);
}

function writeJSON(file: string, value: unknown): void {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function loadJSON<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function positive(value: string | undefined, fallback: number, name: string, integer = true): number {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isSafeInteger(number))) throw new Error(`${name} must be a positive ${integer ? "integer" : "number"}`);
  return number;
}

function latest(id?: string): string {
  if (id) return id;
  try { return loadJSON<{ id: string }>(path.join(ROOT, "latest.json")).id; }
  catch { throw new Error("No autopilot jobs yet. Start one with: morpheus autopilot \"goal\""); }
}

function alive(pid?: number): boolean {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function runAutopilotCLI(argv: string[]): Promise<void> {
  const [action, ...rest] = argv;
  if (action === "setup") { console.log(await setupClosedLid()); return; }
  if (action === "_run") {
    if (rest.length !== 1) throw new Error("Expected one job ID");
    await runWorker(rest[0]);
    return;
  }
  if (action === "status" || action === "stop") {
    if (rest.length > 1) throw new Error(`usage: morpheus autopilot ${action} [id]`);
    const dir = directory(latest(rest[0]));
    const state = loadJSON<State>(path.join(dir, "state.json"));
    const job = loadJSON<Job>(path.join(dir, "job.json"));
    if (ACTIVE.includes(state.status) && !alive(state.pid) && Date.now() - state.createdAt > 15_000) {
      state.status = "interrupted";
      state.reason = "Worker exited without a final checkpoint. Inspect events and saved progress before starting another job.";
    }
    if (action === "stop" && ACTIVE.includes(state.status)) {
      // A file mailbox avoids signalling a PID which may have been reused.
      fs.writeFileSync(path.join(dir, "stop"), "stop\n", { mode: 0o600 });
      console.log(`Stop requested for ${state.id}. The worker will cancel its active task.`);
    }
    console.log(JSON.stringify({ ...state, goal: job.goal, cwd: job.cwd, model: job.model, permissionMode: job.permissionMode ?? "guarded", files: dir }, null, 2));
    return;
  }
  const { values, positionals } = parseArgs({
    args: action === "start" ? rest : argv,
    allowPositionals: true,
    options: {
      model: { type: "string", short: "m" },
      "base-url": { type: "string" },
      local: { type: "boolean", default: false },
      "full-access": { type: "boolean", default: false },
      "max-steps": { type: "string", short: "s" },
      "max-cycles": { type: "string" },
      "max-tokens": { type: "string" },
      hours: { type: "string" },
      "no-keep-awake": { type: "boolean", default: false },
      "closed-lid": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help || !positionals.length) { console.log(USAGE); return; }
  const goal = positionals.join(" ").trim();
  if (!goal) throw new Error("Autopilot needs a non-empty goal");
  const policy = {
    maxSteps: positive(values["max-steps"], DEFAULT_AUTOPILOT_POLICY.maxSteps, "--max-steps"),
    maxCycles: positive(values["max-cycles"], DEFAULT_AUTOPILOT_POLICY.maxCycles, "--max-cycles"),
    maxTotalTokens: positive(values["max-tokens"], DEFAULT_AUTOPILOT_POLICY.maxTotalTokens, "--max-tokens"),
  };
  const hours = positive(values.hours, 8, "--hours", false);
  if (hours > 24 * 30) throw new Error("--hours must be at most 720 (30 days)");
  const { loadEnv, resolveEndpoint } = await import("../runtime");
  loadEnv();
  const endpoint = resolveEndpoint({ isLocal: values.local, model: values.model, baseURL: values["base-url"] });
  const job: Job = {
    id: randomUUID(), goal, cwd: process.cwd(), ...endpoint, isLocal: values.local,
    permissionMode: values["full-access"] ? "fullAccess" : "guarded",
    policy, hours, keepAwake: !values["no-keep-awake"],
    closedLid: values["closed-lid"] || (process.platform === "darwin" && !values["no-keep-awake"]),
  };
  const dir = directory(job.id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeJSON(path.join(dir, "job.json"), job);
  writeJSON(path.join(dir, "state.json"), {
    id: job.id, status: "starting", createdAt: Date.now(), updatedAt: Date.now(), cycle: 0,
  } satisfies State);
  const log = fs.openSync(path.join(dir, "worker.log"), "a", 0o600);
  // The installed bin registers tsx itself; the detached worker does not depend on a parent loader.
  const entry = fileURLToPath(new URL("../../bin/morpheus.mjs", import.meta.url));
  console.log(`Autopilot access mode: ${job.permissionMode === "fullAccess" ? "full access" : "guarded"}`);
  let child;
  try {
    child = spawn(process.execPath, [entry, "autopilot", "_run", job.id], {
      cwd: job.cwd, detached: true, stdio: ["ignore", log, log, "ipc"],
    });
  } finally { fs.closeSync(log); }
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => done(new Error(`Worker did not start within 15 seconds. Inspect ${dir}/worker.log`)), 15_000);
      const done = (error?: Error) => {
        clearTimeout(timeout);
        child.removeListener("error", onError);
        child.removeListener("exit", onExit);
        child.removeListener("message", onMessage);
        error ? reject(error) : resolve();
      };
      const onError = (error: Error) => done(error);
      const onExit = () => done(new Error(`Autopilot worker exited during startup. Inspect ${dir}/worker.log`));
      const onMessage = (message: unknown) => { if (message === "ready") done(); };
      child.once("error", onError);
      child.once("exit", onExit);
      child.on("message", onMessage);
    });
  } catch (error) {
    fs.writeFileSync(path.join(dir, "stop"), "stop\n", { mode: 0o600 });
    throw error;
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
  writeJSON(path.join(ROOT, "latest.json"), { id: job.id });
  console.log(`Autopilot started: ${job.id}\n${job.model} · ${job.cwd}\nProgress: ${dir}\nStatus: morpheus autopilot status\nStop:   morpheus autopilot stop`);
  if (process.platform === "darwin" && job.keepAwake) console.log(LID_NOTICE);
}

async function runWorker(id: string): Promise<void> {
  const dir = directory(id);
  const job = loadJSON<Job>(path.join(dir, "job.json"));
  let state = loadJSON<State>(path.join(dir, "state.json"));
  if (job.id !== id || state.id !== id || state.status !== "starting") throw new Error("Job is already started or invalid");
  // Exclusive claim prevents two workers from executing the same goal.
  const lock = fs.openSync(path.join(dir, "worker.lock"), "wx", 0o600);
  fs.closeSync(lock);
  const controller = new AbortController();
  let timedOut = false;
  let forceExit: ReturnType<typeof setTimeout> | undefined;
  const update = (patch: Partial<State>) => {
    state = { ...state, ...patch, updatedAt: Date.now() };
    writeJSON(path.join(dir, "state.json"), state);
  };
  const events = fs.openSync(path.join(dir, "events.jsonl"), "a", 0o600);
  const event = (type: string, data: unknown) => {
    fs.writeSync(events, `${JSON.stringify({ at: new Date().toISOString(), type, data })}\n`);
  };
  let releasePower = () => {};
  let closedLidLease: PowerLease | undefined;
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    // Misbehaving provider/MCP processes must not keep an unattended worker alive forever.
    forceExit = setTimeout(() => {
      update({ status: timedOut ? "limit_reached" : "stopped", reason: "Cancellation grace period exceeded; worker exited" });
      releasePower();
      process.exit(1);
    }, 15_000);
    forceExit.unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const deadline = Date.now() + job.hours * 3_600_000;
  const timer = setInterval(() => {
    if (Date.now() >= deadline) { timedOut = true; stop(); }
    else if (fs.existsSync(path.join(dir, "stop"))) stop();
  }, 500);
  const heartbeat = setInterval(() => update({}), 10_000);
  try {
    update({ pid: process.pid, status: "running" });
    if (fs.existsSync(path.join(dir, "stop"))) stop();
    if (job.keepAwake && !controller.signal.aborted) releasePower = await keepAwake((warning) => { event("warning", warning); update({ warning }); });
    if (job.closedLid && !controller.signal.aborted) {
      closedLidLease = await acquireClosedLid((reason) => { event("power.lost", reason); update({ warning: reason }); stop(); });
      event("power.ready", "macOS confirmed closed-lid protection");
    }
    process.send?.("ready");
    const [{ runAgent }, { loadEnv, ensureNeoDaemon }, { loadSubagentModels }] = await Promise.all([
      import("../core/agent"), import("../runtime"), import("../core/userSettings"),
    ]);
    loadEnv();
    if (!job.isLocal && !controller.signal.aborted) await ensureNeoDaemon(job.baseURL);
    const result = await executeAutopilot(job.goal, {
      cwd: job.cwd, model: job.model, baseURL: job.baseURL, isLocal: job.isLocal,
      permissionMode: job.permissionMode === "fullAccess" ? "fullAccess" : "guarded",
      sessionId: job.id, promptCacheKey: job.id, abortSignal: controller.signal,
      subagents: { models: loadSubagentModels() },
      onStepStart: (step) => { event("step", step); update({ step }); },
      onToolCall: (name, args) => { event("tool.start", { name, args }); update({ lastTool: name }); },
      onToolResult: (name, result) => event("tool.finish", { name, output: result.output.slice(0, 20_000), metadata: result.metadata }),
      onTextDelta: (delta) => event("text", delta),
      onNarration: (text) => event("narration", text),
    }, job.policy, {
      runAgent,
      checkpoint: async (progress) => {
        writeJSON(path.join(dir, "checkpoint.json"), progress);
        const { history: _history, usage: _usage, ...summary } = progress;
        update(summary);
      },
    });
    if (timedOut) update({ status: "limit_reached", reason: "Elapsed-time limit reached" });
    event("finished", { status: state.status, reason: state.reason });
    fs.writeFileSync(path.join(dir, "result.md"), `${result.response}\n${state.reason ? `\nStop reason: ${state.reason}\n` : ""}`, { mode: 0o600 });
  } catch (error) {
    update({ status: controller.signal.aborted ? (timedOut ? "limit_reached" : "stopped") : "error", reason: error instanceof Error ? error.message : String(error) });
    event("error", state.reason);
  } finally {
    clearInterval(timer);
    clearInterval(heartbeat);
    if (forceExit) clearTimeout(forceExit);
    releasePower();
    await closedLidLease?.release().catch(() => {});
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    fs.closeSync(events);
    // Also closes persistent connections left by failed or cancelled agent initialization.
    const { closeMcpConnections } = await import("../tools/mcp");
    const cleanup = setTimeout(() => process.exit(1), 5_000);
    cleanup.unref();
    await closeMcpConnections();
    clearTimeout(cleanup);
  }
  process.exit((state.status as AutopilotStatus) === "completed" ? 0 : 1);
}
