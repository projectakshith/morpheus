import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canonicalizeTaskState, identifyMessages, prepareHistoryContext, restoreSessionHistory, type TaskState } from "../src/core/history";
import { createHistoryTools } from "../src/core/historyTools";
import type { ChatMessage } from "../src/core/types";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-history-"));
process.env.HOME = temporary;
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function fixture(turns = 5, size = 100): ChatMessage[] {
  return identifyMessages(Array.from({ length: turns }, (_, index) => [
    { role: "user" as const, content: index === 0 ? "Inspect Morpheus commits. Exclude docs." : `follow-up ${index}` },
    { role: "assistant" as const, content: null, tool_calls: [{ id: `call${index}`, type: "function" as const, function: { name: "bash", arguments: JSON.stringify({ command: "git -C /project/morpheus status --short" }) } }] },
    { role: "tool" as const, name: "bash", tool_call_id: `call${index}`, content: `observed-${index}\n${"x".repeat(size)}\nEND-${index}` },
    { role: "assistant" as const, content: index === 0 ? "Morpheus: /project/morpheus, 66 modified files. Split commits by feature." : `done ${index}` },
  ]).flat());
}

function memory(messages: ChatMessage[]) {
  let state: TaskState = { constraints: [], nextSteps: [], evidenceIds: [], updatedAt: 0 };
  const tools = createHistoryTools({ history: () => messages, state: () => state, update: next => { state = next; } });
  return { tools, state: () => state };
}

test("commit inspection survives two follow-ups with all tool evidence below the budget", () => {
  const archive = fixture(3);
  const before = structuredClone(archive);
  const prepared = prepareHistoryContext(archive, { contextLimit: 128000, overheadTokens: 8000 });
  assert.equal(prepared.checkpoint, undefined);
  assert.equal(prepared.messages.length, archive.length);
  assert.match(JSON.stringify(prepared.messages), /66 modified files/);
  assert.match(JSON.stringify(prepared.messages), /observed-0/);
  assert.deepEqual(archive, before);
  assert.deepEqual(identifyMessages(archive), archive);
});

test("pressure retains recent turns, valid call/result pairs and exact retrievable originals", async () => {
  const archive = fixture(35, 8000);
  const before = structuredClone(archive);
  const first = prepareHistoryContext(archive, { contextLimit: 32000, overheadTokens: 5000, query: "Morpheus commits" });
  assert.ok(first.checkpoint);
  assert.ok(first.fits);
  const calls = new Set(first.messages.flatMap(message => message.tool_calls?.map(call => call.id) ?? []));
  for (const message of first.messages.filter(message => message.role === "tool")) assert.ok(calls.has(message.tool_call_id!));
  assert.match(JSON.stringify(first.messages), /observed-34/);
  assert.match(JSON.stringify(first.messages), /66 modified files/, "relevant early answers beat later generic mentions");
  const { tools } = memory(archive);
  const found = JSON.parse(String(await tools.history_search.execute({ query: "observed-0" })));
  assert.equal(found.total, 1);
  const id = found.matches[0].id;
  const firstPage = JSON.parse(String(await tools.history_read.execute({ id, limit: 4000 })));
  const secondPage = JSON.parse(String(await tools.history_read.execute({ id, offset: firstPage.nextOffset, limit: 12000 })));
  assert.equal(firstPage.text + secondPage.text, archive.find(message => message.id === id)!.content);
  const repeat = prepareHistoryContext(archive, { contextLimit: 32000, overheadTokens: 5000, query: "Morpheus commits" });
  assert.deepEqual(repeat.messages, first.messages);
  assert.deepEqual(archive, before);
});

test("context follows the selected model size and fails explicitly when schemas consume it", () => {
  const archive = fixture(20, 2000);
  assert.equal(prepareHistoryContext(archive, { contextLimit: 128000 }).checkpoint, undefined);
  assert.ok(prepareHistoryContext(archive, { contextLimit: 16000 }).checkpoint);
  assert.equal(prepareHistoryContext(archive, { contextLimit: 16000, overheadTokens: 20000 }).fits, false);
});

test("canonical task identity changes only when task semantics change", () => {
  const initial = canonicalizeTaskState({ objective: "Assess example.edu", constraints: [], nextSteps: ["Map routes"], evidenceIds: [], updatedAt: 1 });
  assert.match(initial.taskId ?? "", /^[0-9a-f-]{36}$/);
  assert.match(initial.canonicalTaskDigest ?? "", /^[0-9a-f]{64}$/);

  const progressOnly = canonicalizeTaskState({ ...initial, nextSteps: ["Test auth"], evidenceIds: ["evidence-1"], updatedAt: 2 });
  assert.equal(progressOnly.taskId, initial.taskId);
  assert.equal(progressOnly.canonicalTaskDigest, initial.canonicalTaskDigest);

  const changed = canonicalizeTaskState({ ...progressOnly, objective: "Verify access controls" });
  assert.notEqual(changed.taskId, initial.taskId);
  assert.notEqual(changed.canonicalTaskDigest, initial.canonicalTaskDigest);
});

test("task state requires original user constraints and successful result references", async () => {
  const archive = fixture();
  const { tools, state } = memory(archive);
  await tools.task_state.execute({ action: "update", objective: "Commit Morpheus work", sourceId: archive[0].id,
    constraints: [{ text: "Exclude docs.", sourceId: archive[0].id }], evidenceIds: [archive[2].id], nextSteps: ["Inspect diffs"] });
  assert.equal(state().constraints[0].text, "Exclude docs.");
  assert.match(state().taskId ?? "", /^[0-9a-f-]{36}$/);
  assert.match(state().canonicalTaskDigest ?? "", /^[0-9a-f]{64}$/);
  await assert.rejects(() => tools.task_state.execute({ action: "update", constraints: [{ text: "Invented instruction", sourceId: archive[0].id }] }), /quote/);
  await assert.rejects(() => tools.task_state.execute({ action: "update", evidenceIds: [archive[0].id] }), /successful/);
  archive[2].isError = true;
  await assert.rejects(() => tools.task_state.execute({ action: "update", evidenceIds: [archive[2].id] }), /successful/);
  assert.equal(state().constraints[0].text, "Exclude docs.", "failed updates must not change saved state");
});

test("legacy recursive summaries recover the commit breakdown and original output from threads", () => {
  const result = restoreSessionHistory([{ role: "user", content: "Earlier conversation requests (condensed): Earlier conversation requests (condensed):" }], [{
    id: "turn1", index: 1, prompt: "inspect commits", response: "66 modified files; split by feature", isExpanded: false,
    status: "completed", startTime: 1, stepCount: 1,
    steps: [{ id: "git1", type: "tool", name: "bash", args: { command: "git status" }, output: " M src/core/agent.ts" }],
  }]);
  assert.equal(result.length, 4);
  assert.match(String(result[3].content), /66 modified/);
  assert.equal(result[2].content, " M src/core/agent.ts");
  assert.deepEqual(restoreSessionHistory(result, []), result);
});

function response(delta: object, finish = "stop"): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
}

test("real agent switches workspace for subsequent shell calls and preserves it on the next run", async () => {
  const { runAgent } = await import("../src/core/agent");
  const home = path.join(temporary, "launch");
  const project = path.join(temporary, "project");
  await fsp.mkdir(home, { recursive: true });
  await fsp.mkdir(project, { recursive: true });
  let state: TaskState | undefined;
  const history: ChatMessage[] = [{ id: "known-project", role: "assistant", content: `The project is ${project}; 66 files changed.` }];
  const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
  let index = 0;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    index++;
    if (index === 1) return response({ tool_calls: [{ index: 0, id: "load-state", function: { name: "load_tools", arguments: JSON.stringify({ group: "task" }) } }] }, "tool_calls");
    if (index === 2) return response({ tool_calls: [{ index: 0, id: "select", function: { name: "task_state", arguments: JSON.stringify({ action: "workspace", workspace: project, sourceId: "known-project" }) } }] }, "tool_calls");
    if (index === 3) return response({ tool_calls: [{ index: 0, id: "pwd", function: { name: "bash", arguments: JSON.stringify({ command: "pwd" }) } }] }, "tool_calls");
    return response({ content: "Ready." });
  }) as typeof fetch;
  const result = await runAgent("continue the commit plan", history, { cwd: home, model: "codex/gpt-6-luna", baseURL: "http://127.0.0.1:8787/v1", apiKey: "fixture", disableSubagents: true,
    onTaskState: next => { state = next; } });
  assert.equal(result.error, undefined);
  const observed = result.messages.find(message => message.tool_call_id === "pwd" && message.role === "tool");
  assert.match(String(observed?.content), new RegExp(project));
  assert.equal(state?.workspace, await fsp.realpath(project));
  assert.ok(result.messages.every(message => message.id));
  assert.ok(result.messages.some(message => message.id === "known-project"));
  const next = await runAgent("yes proceed", result.messages, { cwd: home, taskState: state, model: "codex/gpt-6-luna", baseURL: "http://127.0.0.1:8787/v1", apiKey: "fixture", disableSubagents: true });
  assert.equal(next.error, undefined);
  assert.match(requests.at(-1)!.messages[0].content, new RegExp(`cwd: ${await fsp.realpath(project)}`));
  assert.match(JSON.stringify(requests.at(-1)!.messages), /66 files changed/);
});

test("attack commands persist their objective before starting and restore it on session resume", async () => {
  const { SessionHost } = await import("../src/server/sessionHost");
  type SessionData = import("../src/core/session").SessionData;
  let saved: SessionData | undefined;
  const deps: import("../src/server/sessionHost").SessionHostDeps = {
    isLocal: true,
    baseURL: "http://127.0.0.1:8787/v1",
    persist: async data => { saved = structuredClone(data); },
    runAgent: async (prompt, messages, options) => {
      assert.equal(options.taskState?.objective, prompt);
      return {
        text: "Started.",
        messages: identifyMessages([...messages, { role: "user", content: prompt }, { role: "assistant", content: "Started." }]),
        steps: 1,
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      };
    },
  };
  const host = new SessionHost(deps, { cwd: temporary, model: "local/first" });
  assert.equal(await host.runCommand("/attack example.edu"), true);
  assert.equal(await host.runCommand("/attack drill --goal verify-access"), true);
  for (let i = 0; host.isRunning && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 2));
  await host.shutdown();
  assert.match(saved?.taskState?.objective ?? "", /verify-access/);
  assert.deepEqual(saved?.taskState?.nextSteps, ["Formulate a falsifiable attack hypothesis", "Run the primary probe with a negative control"]);

  const reopened = new SessionHost(deps, { cwd: temporary, model: "local/second", data: saved });
  reopened.startTurn("continue");
  for (let i = 0; reopened.isRunning && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 2));
  await reopened.shutdown();
  assert.match(saved?.taskState?.objective ?? "", /verify-access/);
  host.dispose();
  reopened.dispose();
});

test("session persistence and model switching retain task state and original evidence", async () => {
  const { SessionHost } = await import("../src/server/sessionHost");
  type SessionData = import("../src/core/session").SessionData;
  let saved: SessionData | undefined;
  const original = fixture(3);
  const task: TaskState = { objective: "Commit existing work", constraints: [{ text: "Exclude docs.", sourceId: original[0].id! }],
    nextSteps: ["Inspect diffs"], evidenceIds: [original[2].id!], workspace: temporary, updatedAt: 1 };
  const deps: import("../src/server/sessionHost").SessionHostDeps = {
    isLocal: true, baseURL: "http://127.0.0.1:8787/v1",
    persist: async data => { saved = JSON.parse(JSON.stringify(data)); },
    runAgent: async (prompt, messages, options) => {
      assert.deepEqual(options.taskState?.constraints, task.constraints);
      options.onTaskState?.(task);
      const next = identifyMessages([...messages, { role: "user", content: prompt }, { role: "assistant", content: "Continue inspecting diffs" }]);
      options.onHistoryUpdate?.(next);
      return { text: "Continue inspecting diffs", messages: next, steps: 1, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
    },
  };
  const data: SessionData = { id: "persistence-fixture", cwd: temporary, title: "Commit plan", model: "local/first", createdAt: 1, updatedAt: 1,
    history: original, threads: [], findings: [], fileEdits: [], taskState: task };
  const host = new SessionHost(deps, { cwd: temporary, model: data.model, data });
  host.startTurn("proceed");
  await host.shutdown();
  assert.ok(saved);
  const reopened = new SessionHost(deps, { cwd: temporary, model: "local/second", data: saved });
  reopened.setModel("local/second");
  reopened.startTurn("continue without docs");
  // Let the fixture complete before shutting down, which deliberately aborts active work.
  for (let i = 0; reopened.isRunning && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 2));
  await reopened.shutdown();
  assert.equal(saved!.model, "local/second");
  assert.equal(saved!.taskState?.workspace, temporary);
  assert.equal(saved!.history.find(message => message.id === original[2].id)?.content, original[2].content);
  host.dispose();
  reopened.dispose();
});

test("repository MCP defaults use only a verified active workspace and preserve explicit overrides", async () => {
  const { completeGroundedMcpArguments } = await import("../src/core/agent");
  const tool = { name: "mcp_seraph_get_working_tree_status", description: "Git status", parameters: { type: "object" as const, properties: { repo: { type: "string" } } }, execute: async () => "" };
  assert.deepEqual(completeGroundedMcpArguments(tool, { repo: null }, "continue", "/project/morpheus"), { repo: "/project/morpheus" });
  assert.deepEqual(completeGroundedMcpArguments(tool, { repo: "/other" }, "continue", "/project/morpheus"), { repo: "/other" });
  assert.deepEqual(completeGroundedMcpArguments(tool, { repo: null }, "continue"), { repo: null });
});

test("retrieving a correction also recovers the answer that correction refers to", () => {
  const archive = identifyMessages([
    { role: "user", content: "Inspect this project" },
    { role: "assistant", content: "66 modified files; group alpha, beta, gamma." },
    { role: "user", content: "Exclude documentation from the commits" },
    { role: "assistant", content: "I will exclude documentation." },
    ...fixture(50, 4000),
  ]);
  const prepared = prepareHistoryContext(archive, { contextLimit: 32000, query: "exclude documentation", overheadTokens: 5000 });
  assert.ok(prepared.fits);
  assert.match(JSON.stringify(prepared.messages), /group alpha, beta, gamma/);
});

test("history context does not prepend transcript label to assistant messages and cleans legacy leaked labels", () => {
  const archive = identifyMessages([
    { role: "user", content: "hello" },
    { role: "assistant", content: "[transcript msg_old_123]\nI am Morpheus." },
    { role: "user", content: "what is next?" },
    { role: "assistant", content: "Ready to work." },
  ]);
  const prepared = prepareHistoryContext(archive, { contextLimit: 32000 });
  const assistantMsgs = prepared.messages.filter(m => m.role === "assistant");
  assert.equal(assistantMsgs.length, 2);
  assert.equal(assistantMsgs[0].content, "I am Morpheus.");
  assert.equal(assistantMsgs[1].content, "Ready to work.");
  // Ensure none of the assistant messages start with [transcript
  for (const m of assistantMsgs) {
    assert.doesNotMatch(String(m.content), /^\[transcript/);
  }
});

test("autopilot continuation receives updated task state alongside original results", async () => {
  const { executeAutopilot, DEFAULT_AUTOPILOT_POLICY } = await import("../src/autopilot/runner");
  let cycles = 0;
  const state: TaskState = { objective: "Inspect commits", workspace: temporary, constraints: [], evidenceIds: [], nextSteps: ["Review diffs"], updatedAt: 1 };
  const original = fixture(1);
  const result = await executeAutopilot("continue", {}, { ...DEFAULT_AUTOPILOT_POLICY, maxCycles: 2 }, {
    runAgent: async (_prompt, history, options) => {
      if (++cycles === 1) options.onTaskState?.(state);
      else { assert.deepEqual(options.taskState, state); assert.deepEqual(history, original); }
      return { text: "Continue", messages: original, steps: 1, stopReason: cycles === 1 ? "step_limit" : "completed", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
    },
    checkpoint: async () => {},
  });
  assert.equal(result.status, "completed");
});
