import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { SessionHost, type SessionHostDeps } from "../src/server/sessionHost";
import { acquireClosedLid, powerRequest, installationScript } from "../src/autopilot/closedLid";
import { getCommandSuggestions } from "../src/autocomplete/providers/commandProvider";
import type { AgentOptions, AgentRunResult, ChatMessage } from "../src/core/types";

const usage = { promptTokens: 100, completionTokens: 10, totalTokens: 110 };
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-autopilot-mode-"));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function settled(host: SessionHost) {
  for (let i = 0; i < 300; i++) {
    if (!host.isRunning && host.snapshot().status !== "running" && !host.snapshot().autopilot) return;
    await sleep(5);
  }
  throw new Error("Session did not settle");
}
function result(history: ChatMessage[] = [], overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return { text: "Implemented and verified", messages: [...history, { role: "assistant", content: "Saved verified work" }], steps: 1, usage, stopReason: "completed", ...overrides };
}
function createHost(overrides: Partial<SessionHostDeps> = {}) {
  let releases = 0;
  let acquisitions = 0;
  let lost: (reason: string) => void = () => {};
  const persisted: unknown[] = [];
  const host = new SessionHost({
    runAgent: async (_prompt, history) => result(history),
    persist: async (data) => { persisted.push(structuredClone(data)); }, baseURL: "", isLocal: true,
    permissionMode: () => "guarded",
    autopilotPower: {
      acquire: async (onLost) => { lost = onLost; acquisitions++; return { release: async () => { releases++; } }; },
      setup: async () => "Helper installed", status: async () => "SleepDisabled=1",
    },
    ...overrides,
  }, { cwd: fixture, model: "test" });
  return { host, persisted, releases: () => releases, acquisitions: () => acquisitions, losePower: (reason: string) => lost(reason) };
}

test("in-app /autopilot goal uses live events, full access, continuations, and restores sleep after completion", async () => {
  let calls = 0;
  const options: AgentOptions[] = [];
  const { host, releases, acquisitions, persisted } = createHost({
    runAgent: async (prompt, history, opts = {}) => {
      options.push(opts);
      assert.match(prompt, /Morpheus autopilot/);
      opts.onStepStart?.(1);
      opts.onToolCall?.("read_file", { filePath: "a.ts" }, "read");
      opts.onToolResult?.("read_file", { output: "a" }, "read");
      opts.onTextDelta?.("Verified result");
      return result(history, { stopReason: ++calls === 1 ? "step_limit" : "completed" });
    },
  });
  await host.runCommand("/autopilot Implement the settings page");
  await settled(host);
  assert.equal(calls, 2);
  assert.ok(options.every((option) => option.permissionMode === "fullAccess"));
  assert.equal(acquisitions(), 1);
  assert.equal(releases(), 1);
  assert.equal(host.snapshot().autopilot, false);
  assert.equal(host.snapshot().closedLidReady, false);
  assert.equal(host.snapshot().threads.at(-1)?.status, "completed");
  assert.ok(host.snapshot().threads.at(-1)?.steps.some((step) => step.name === "read_file"));
  assert.ok(persisted.length >= 3);
  await host.shutdown();
});

test("on/status/off work inside Morpheus without running a model or changing normal permissions", async () => {
  let permission: string | undefined;
  const { host, releases } = createHost({ runAgent: async (_prompt, history, options) => { permission = options?.permissionMode; return result(history); } });
  await host.runCommand("/autopilot on");
  assert.equal(host.snapshot().closedLidReady, true);
  await host.runCommand("/autopilot status");
  assert.match(host.snapshot().threads.at(-1)!.response, /closed-lid protection confirmed/);
  await host.runCommand("/autopilot off");
  assert.equal(releases(), 1);
  host.startTurn("ordinary task");
  await settled(host);
  assert.equal(permission, "guarded");
  await host.shutdown();
});

test("no helper means no ready badge and no unattended model run", async () => {
  let runs = 0;
  const { host } = createHost({
    runAgent: async () => { runs++; return result(); },
    autopilotPower: { acquire: async () => { throw new Error("connect ENOENT"); }, setup: async () => "", status: async () => "" },
  });
  await host.runCommand("/autopilot do the task");
  assert.equal(runs, 0);
  assert.equal(Boolean(host.snapshot().autopilot), false);
  assert.match(host.snapshot().threads.at(-1)!.response, /\/autopilot setup/);
  await host.shutdown();
});

test("losing power protection aborts work, clears queued tasks, and turns off the mode", async () => {
  const { host, losePower, releases } = createHost({
    runAgent: async (_prompt, history, options = {}) => {
      await new Promise<void>((resolve) => options.abortSignal!.addEventListener("abort", () => resolve(), { once: true }));
      return result(history, { aborted: true, stopReason: "aborted" });
    },
  });
  await host.runCommand("/autopilot on");
  host.startTurn("long task");
  host.startTurn("queued task");
  await sleep(5);
  losePower("Battery low");
  await settled(host);
  assert.equal(host.snapshot().queued, 0);
  assert.equal(releases(), 1);
  assert.ok(host.snapshot().threads.some((thread) => thread.response.includes("Battery low")));
  assert.ok(host.snapshot().threads.some((thread) => thread.prompt === "long task" && thread.status === "aborted"));
  await host.shutdown();
});

test("cancelling during activation releases a late lease instead of turning the mode back on", async () => {
  let resolve!: (lease: { release(): Promise<void> }) => void;
  let releases = 0;
  const { host } = createHost({
    autopilotPower: { acquire: () => new Promise((r) => { resolve = r; }), setup: async () => "", status: async () => "" },
  });
  const enabling = host.setAutopilot(true);
  await sleep(1);
  host.abort();
  resolve({ release: async () => { releases++; } });
  await assert.rejects(enabling, /cancelled/);
  assert.equal(releases, 1);
  assert.equal(Boolean(host.snapshot().autopilot), false);
  await host.shutdown();
});

test("provider authentication failure releases closed-lid protection", async () => {
  const { host, releases } = createHost({ checkAuth: async () => "Authentication required" });
  await host.runCommand("/autopilot on");
  host.startTurn("task");
  await settled(host);
  assert.equal(releases(), 1);
  assert.equal(host.snapshot().threads.at(-1)?.status, "error");
  await host.shutdown();
});

test("closed-lid lease heartbeats detect helper failure without leaving an orphan renewal timer", async () => {
  const actions: string[] = [];
  let lost = "";
  const lease = await acquireClosedLid((reason) => { lost = reason; }, async (body) => {
    actions.push(String(body.action));
    if (body.action === "acquire") return { ok: true, token: "lease", version: 4, sleepDisabled: 1 };
    if (body.action === "renew") throw new Error("helper restarted");
    return { ok: true };
  }, 5);
  await sleep(25);
  await lease.release();
  assert.equal(lost, "helper restarted");
  assert.deepEqual(actions, ["acquire", "renew", "release"]);
});

test("old helpers cannot report display-ready and their unneeded acquisition is released", async () => {
  const actions: string[] = [];
  await assert.rejects(acquireClosedLid(() => {}, async (body) => {
    actions.push(String(body.action));
    return body.action === "acquire" ? { ok: true, token: "old", sleepDisabled: 1 } : { ok: true };
  }), /lid-close display fix/);
  assert.deepEqual(actions, ["acquire", "release"]);
});

test("power socket transport uses newline JSON and reports rejected requests", async () => {
  const socketPath = path.join(os.tmpdir(), `mp-${process.pid}-${Date.now()}.sock`);
  const server = net.createServer((socket) => {
    socket.once("data", (data) => {
      const request = JSON.parse(data.toString());
      socket.end(`${JSON.stringify(request.action === "status" ? { ok: true, sleepDisabled: 1, leases: 1 } : { ok: false, error: "Denied" })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    assert.equal((await powerRequest({ action: "status" }, socketPath)).sleepDisabled, 1);
    await assert.rejects(powerRequest({ action: "bad" }, socketPath), /Denied/);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test("helper installer validates inputs, verifies binary digest, and never grants sudo to Morpheus", () => {
  const script = installationScript("/tmp/has 'quotes' and $(nope)/helper", "a".repeat(64), 501);
  assert.match(script, /shasum -a 256/);
  assert.match(script, /PrivilegedHelperTools/);
  assert.ok(!/sudoers|NOPASSWD|chmod 4[0-9]{3}/.test(script));
  assert.throws(() => installationScript("/tmp/helper", "untrusted", 501), /Invalid/);
  assert.throws(() => installationScript("/tmp/helper", "a".repeat(64), 0), /Invalid/);
});

test("autopilot is discoverable in slash-command completion", () => {
  const context = { input: "/autopilot ", cursorPos: 11, cwd: fixture, history: [] };
  const suggestions = getCommandSuggestions(context);
  assert.deepEqual(suggestions.map((item) => item.insertText), ["/autopilot setup", "/autopilot on", "/autopilot off", "/autopilot status"]);
});
