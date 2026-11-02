import test from "node:test";
import assert from "node:assert/strict";
import { AwakeCommand, parseAwakeDuration, AWAKE_PRESETS } from "../src/commands/awake";
import { commandRegistry } from "../src/commands/registry";
import { getCommandSuggestions } from "../src/autocomplete/providers/commandProvider";
import type { PowerRequest } from "../src/autopilot/closedLid";
import type { CommandContext } from "../src/commands/types";
import type { Thread } from "../src/core/thread";

function context(text: string) {
  let threads: Thread[] = [];
  const ctx: CommandContext = {
    taskText: text, cwd: "/tmp", currentModel: "test", baseURL: "", threadsCount: 0,
    setCurrentModel: () => {}, setIsModelSelectorOpen: () => {}, setPromptHistory: () => {},
    setThreads: (value) => { threads = typeof value === "function" ? value(threads) : value; },
  };
  return { ctx, response: () => threads.at(-1)?.response ?? "" };
}

test("awake defaults to two hours and requires an explicit option for indefinite operation", () => {
  for (const value of ["", "on", "ON"]) assert.equal(parseAwakeDuration(value), 7200);
  for (const value of ["always", "forever", "on forever"]) assert.equal(parseAwakeDuration(value), null);
  for (const [value, seconds] of [["30m", 1800], ["1h", 3600], ["2h", 7200], ["8h", 28800], ["1h30m", 5400], ["on 2h", 7200], ["0.5h", 1800], ["1d 2h", 93600], ["1s", 1]] as const) {
    assert.equal(parseAwakeDuration(value), seconds, value);
  }
});

test("invalid or excessive timers are rejected without contacting the power helper", async () => {
  let requests = 0;
  const command = new AwakeCommand(async () => { requests++; return { ok: true, version: 4 }; });
  for (const value of ["0h", "-2h", "100d", "two hours", "2hours", "Infinityh", "2h garbage", "0.1s"]) {
    const output = context(`/awake ${value}`);
    await command.execute(output.ctx.taskText, output.ctx);
    assert.match(output.response(), /Use \/awake for 2 hours/);
  }
  assert.equal(requests, 0);
});

test("manual awake is shared across command instances and sessions, and a new duration replaces the timer", async () => {
  let enabled = false;
  let seconds: number | null = null;
  const request: PowerRequest = async (body) => {
    if (body.action === "status") return { ok: true, version: 4 };
    if (body.action === "awake.start") { enabled = true; seconds = body.seconds as number | null; }
    if (body.action === "awake.stop") enabled = false;
    return { ok: true, enabled, sleepDisabled: enabled ? 1 : 0, until: seconds == null ? null : Date.now() / 1000 + seconds, remainingSeconds: seconds };
  };
  const first = new AwakeCommand(request);
  const second = new AwakeCommand(request);
  const on = context("/awake");
  await first.execute(on.ctx.taskText, on.ctx);
  assert.equal(seconds, 7200);
  assert.match(on.response(), /120 min remaining/);
  assert.match(on.response(), /stays active if you close Morpheus/);
  const forever = context("/awake forever");
  await first.execute(forever.ctx.taskText, forever.ctx);
  assert.equal(seconds, null);
  assert.match(forever.response(), /no time limit/);
  const status = context("/awake status");
  await second.execute(status.ctx.taskText, status.ctx);
  assert.match(status.response(), /Awake on/);
  const timed = context("/awake 2h");
  await second.execute(timed.ctx.taskText, timed.ctx);
  assert.equal(seconds, 7200);
  assert.match(timed.response(), /120 min remaining/);
  assert.match(timed.response(), /replaces any previous/);
  const off = context("/awake off");
  await first.execute(off.ctx.taskText, off.ctx);
  assert.match(off.response(), /Awake off/);
  assert.equal(enabled, false);
});

test("awake off reports automatic protection held by other work without releasing it", async () => {
  const actions: string[] = [];
  const command = new AwakeCommand(async (body) => {
    actions.push(String(body.action));
    return body.action === "status" ? { ok: true, version: 4 } : { ok: true, enabled: false, otherLeases: 1, sleepDisabled: 1 };
  });
  const output = context("/awake off");
  await command.execute(output.ctx.taskText, output.ctx);
  assert.deepEqual(actions, ["status", "awake.stop"]);
  assert.match(output.response(), /Other active work still has automatic power protection/);
});

test("old or missing helpers give a setup instruction instead of claiming protection", async () => {
  for (const request of [async () => ({ ok: true, version: 2 }), async () => ({ ok: true, version: 3 }), async () => { throw new Error("connect ENOENT"); }]) {
    const command = new AwakeCommand(request);
    const output = context("/awake");
    await command.execute(output.ctx.taskText, output.ctx);
    assert.match(output.response(), /\/awake setup/);
    assert.ok(!output.response().includes("protection confirmed"));
  }
});

test("older timer-capable helpers can still cancel manual awake before updating", async () => {
  const actions: string[] = [];
  const command = new AwakeCommand(async (body) => {
    actions.push(String(body.action));
    return body.action === "status" ? { ok: true, version: 3 } : { ok: true, enabled: false, sleepDisabled: 0 };
  });
  const output = context("/awake off");
  await command.execute(output.ctx.taskText, output.ctx);
  assert.deepEqual(actions, ["status", "awake.stop"]);
  assert.match(output.response(), /Awake off/);
});

test("help and autocomplete expose standalone awake and its preset arguments", async () => {
  const output = context("/awake help");
  assert.equal(await commandRegistry.dispatch(output.ctx.taskText, output.ctx), true);
  assert.match(output.response(), /Autopilot manages its own protection automatically/);
  const suggestions = getCommandSuggestions({ input: "/awake ", cursorPos: 7, cwd: "/tmp", history: [] });
  assert.deepEqual(suggestions.map((suggestion) => suggestion.insertText), AWAKE_PRESETS.map((preset) => `/awake ${preset.name}`));
});
