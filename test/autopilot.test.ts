import test from "node:test";
import assert from "node:assert/strict";
import { executeAutopilot, DEFAULT_AUTOPILOT_POLICY, type AutopilotProgress } from "../src/autopilot/runner";
import type { AgentOptions, AgentRunResult, ChatMessage } from "../src/core/types";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { keepAwake } from "../src/autopilot/power";

const usage = { promptTokens: 100, completionTokens: 20, totalTokens: 120 };
function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return { text: "Implemented and verified", steps: 2, messages: [{ role: "assistant", content: "Saved tool history" }], usage, stopReason: "completed", ...overrides };
}
const policy = { ...DEFAULT_AUTOPILOT_POLICY, maxCycles: 3 };

test("autopilot uses job-scoped full access, saves a final checkpoint, and preserves caller settings", async () => {
  const original: AgentOptions = { model: "test", permissionMode: "fullAccess" };
  const checkpoints: AutopilotProgress[] = [];
  const final = await executeAutopilot("fix it", original, policy, {
    runAgent: async (prompt, history, options) => {
      assert.match(prompt, /User goal:\nfix it/);
      assert.equal(history.length, 0);
      assert.equal(options.permissionMode, "fullAccess");
      assert.equal(options.maxTotalTokens, policy.maxTotalTokens);
      assert.equal(options.maxSteps, policy.maxSteps);
      return result();
    },
    checkpoint: async (progress) => { checkpoints.push(structuredClone(progress)); },
  });
  assert.equal(original.permissionMode, "fullAccess");
  assert.equal(final.status, "completed");
  assert.equal(final.chargedTokens, 120);
  assert.deepEqual(checkpoints.at(-1), final);
});

test("guarded autopilot records an approval blocker and lets the cycle finish independent work", async () => {
  const final = await executeAutopilot("Prepare the project", {}, policy, {
    runAgent: async (_prompt, _history, options) => {
      assert.equal(options.permissionMode, "guarded");
      const decision = await options.onPermissionRequest!({
        id: "approve-1", tool: "write_file", args: { filePath: "/outside" },
        reason: "Outside the workspace", cancel() {},
      });
      assert.equal(decision, "deny");
      return result({ text: "Inspected the project." });
    },
    checkpoint: async () => {},
  });
  assert.equal(final.status, "needs_attention");
  assert.equal(final.response, "Inspected the project.");
  assert.deepEqual(final.blockedPermissions, [
    { id: "approve-1", tool: "write_file", reason: "Outside the workspace" },
  ]);
});

test("step-limit continuation keeps completed tool results and reduces the cumulative budget", async () => {
  const history: ChatMessage[] = [{ role: "tool", tool_call_id: "write", content: "File successfully written" }];
  let calls = 0;
  const final = await executeAutopilot("fix it", {}, policy, {
    runAgent: async (prompt, messages, options) => {
      assert.equal(options.permissionMode, "guarded");
      if (++calls === 1) return result({ stopReason: "step_limit", messages: history, findings: [{ topic: "test", takeaway: "check" }] });
      assert.equal(messages, history);
      assert.match(prompt, /Do not repeat actions that already succeeded/);
      assert.equal(options.maxTotalTokens, policy.maxTotalTokens - 120);
      assert.deepEqual(options.findings, [{ topic: "test", takeaway: "check" }]);
      return result();
    },
    checkpoint: async () => {},
  });
  assert.equal(final.status, "completed");
  assert.equal(final.cycle, 2);
  assert.equal(final.usage?.totalTokens, 240);
});

test("context-limit continuation preserves original results for budgeted request projection", async () => {
  let calls = 0;
  const final = await executeAutopilot("fix it", {}, policy, {
    runAgent: async (_prompt, messages) => {
      if (++calls === 1) return result({ stopReason: "context_limit", text: "Wrote file; tests remain" });
      assert.equal(messages.length, 1);
      assert.equal(messages[0].content, "Saved tool history");
      return result();
    },
    checkpoint: async () => {},
  });
  assert.equal(final.status, "completed");
});

test("questions record essential blockers without waiting or fabricating user selections", async () => {
  const final = await executeAutopilot("configure service", {}, policy, {
    runAgent: async (_prompt, _history, options) => {
      await assert.rejects(options.onAskQuestions!([{ id: "account", title: "Which account owns the service?" }]), /No operator is available/);
      return result();
    },
    checkpoint: async () => {},
  });
  assert.equal(final.status, "needs_attention");
  assert.match(final.reason!, /Which account/);
});

test("cancellation stops before another model call and also overrides a late completion", async () => {
  const before = new AbortController();
  before.abort();
  const first = await executeAutopilot("fix it", { abortSignal: before.signal }, policy, {
    runAgent: async () => { throw new Error("should not be called"); }, checkpoint: async () => {},
  });
  assert.equal(first.status, "stopped");
  const during = new AbortController();
  const second = await executeAutopilot("fix it", { abortSignal: during.signal }, policy, {
    runAgent: async () => { during.abort(); return result(); }, checkpoint: async () => {},
  });
  assert.equal(second.status, "stopped");
});

test("cycle, token, loop, and missing-usage limits are never reported as completion", async () => {
  for (const stopReason of ["step_limit", "token_budget", "loop_guard", "truncated_tool"] as const) {
    let calls = 0;
    const final = await executeAutopilot("fix it", {}, { ...policy, maxCycles: 2 }, {
      runAgent: async () => { calls++; return result({ stopReason }); }, checkpoint: async () => {},
    });
    assert.equal(final.status, "limit_reached");
    assert.equal(calls, stopReason === "step_limit" ? 2 : 1);
  }
  let calls = 0;
  const final = await executeAutopilot("fix it", {}, { ...policy, maxTotalTokens: 120 }, {
    runAgent: async () => { calls++; return result({ stopReason: "step_limit" }); }, checkpoint: async () => {},
  });
  assert.equal(final.status, "limit_reached");
  assert.equal(calls, 1);
  const unreported = await executeAutopilot("fix it", {}, policy, {
    runAgent: async () => result({ stopReason: "step_limit", usage: { ...usage, reported: false } }), checkpoint: async () => {},
  });
  assert.equal(unreported.status, "limit_reached");
  assert.match(unreported.reason!, /did not report usage/);
});

test("only known transient provider failures retry, with a bounded number of attempts", async () => {
  for (const error of ["503 temporarily unavailable", "401 invalid API key", "unknown error after tool side effect"]) {
    let calls = 0;
    const final = await executeAutopilot("fix it", {}, { ...policy, maxCycles: 5 }, {
      runAgent: async (_prompt, history) => {
        if (++calls > 1) assert.equal(history[0].content, "Saved tool history");
        return result({ stopReason: "error", error });
      }, checkpoint: async () => {},
    });
    assert.equal(final.status, "error");
    assert.equal(calls, error.startsWith("503") ? 3 : 1);
  }
});

test("weighted budget counts cached input at ten percent across cycles", async () => {
  let calls = 0;
  const final = await executeAutopilot("fix it", {}, { ...policy, maxTotalTokens: 200 }, {
    runAgent: async (_prompt, _messages, options) => {
      if (++calls === 1) return result({ stopReason: "step_limit", usage: { ...usage, cachedInputTokens: 100 } });
      assert.equal(options.maxTotalTokens, 170);
      return result();
    }, checkpoint: async () => {},
  });
  assert.equal(final.chargedTokens, 150);
});

test("invalid policies reject before execution", async () => {
  await assert.rejects(executeAutopilot("fix it", {}, { ...policy, maxCycles: NaN }, {
    runAgent: async () => result(), checkpoint: async () => {},
  }), /positive integer/);
});

test("macOS assertion permits display sleep, watches the worker PID, and is released", async () => {
  const fake = new EventEmitter() as EventEmitter & { kill: () => boolean };
  let killed = false;
  fake.kill = () => { killed = true; fake.emit("exit", 0); return true; };
  const warnings: string[] = [];
  const launch = ((command: string, args: string[]) => {
    assert.equal(command, "/usr/bin/caffeinate");
    assert.deepEqual(args, ["-i", "-s", "-w", String(process.pid)]);
    queueMicrotask(() => fake.emit("spawn"));
    return fake;
  }) as unknown as typeof spawn;
  const release = await keepAwake((warning) => warnings.push(warning), "darwin", launch);
  release();
  assert.equal(killed, true);
  assert.deepEqual(warnings, []);
});

test("keep-awake failure is visible without crashing the job", async () => {
  const fake = new EventEmitter();
  const warnings: string[] = [];
  const launch = (() => { queueMicrotask(() => fake.emit("error", new Error("unavailable"))); return fake; }) as unknown as typeof spawn;
  await keepAwake((warning) => warnings.push(warning), "darwin", launch);
  assert.match(warnings[0], /Could not prevent sleep.*unavailable/);
});
