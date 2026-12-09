import test, { before, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ChatMessage } from "../src/core/types";

/* The session logger writes under $HOME, so point it at a temp dir before loading the agent. */
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-loop-"));
process.env.HOME = sandbox;
const workspace = path.join(sandbox, "workspace");
fs.mkdirSync(workspace);
fs.writeFileSync(path.join(workspace, "big.ts"), Array.from({ length: 200 }, (_, i) => `const v${i} = ${i};`).join("\n"));

let runAgent: typeof import("../src/core/agent").runAgent;
let completeGroundedMcpArguments: typeof import("../src/core/agent").completeGroundedMcpArguments;
before(async () => {
  ({ runAgent, completeGroundedMcpArguments } = await import("../src/core/agent"));
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function sse(chunks: object[], usage?: { promptTokens: number; completionTokens: number }): Response {
  if (usage) {
    chunks.push({
      usage: {
        prompt_tokens: usage.promptTokens,
        completion_tokens: usage.completionTokens,
        total_tokens: usage.promptTokens + usage.completionTokens,
      },
    });
  }
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200 });
}

function toolCall(id: string, name: string, args: object, usage?: { promptTokens: number; completionTokens: number }): Response {
  return sse([
    { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ], usage);
}

test("MCP search calls inherit a missing query from the user request without guessing symbols", () => {
  const tool = {
    name: "mcp_seraph_search_code",
    description: "Search code",
    parameters: {
      type: "object" as const,
      properties: { query: { type: "string", description: "Search query" }, symbol: { type: "string" } },
      required: ["query", "symbol"],
    },
    execute: async () => "",
  };
  assert.deepEqual(
    completeGroundedMcpArguments(tool, {}, "Inspect how this repository starts subprocesses"),
    { query: "Inspect how this repository starts subprocesses" }
  );
});

function multipleToolCalls(calls: Array<{ id: string; name: string; args: object }>): Response {
  return sse([
    { choices: [{ delta: { tool_calls: calls.map((call, index) => ({
      index,
      id: call.id,
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    })) } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]);
}

function text(content: string, usage?: { promptTokens: number; completionTokens: number }): Response {
  return sse([
    { choices: [{ delta: { content } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
  ], usage);
}

function scriptModel(turns: Response[]): { requests: Array<{ messages: any[]; tools?: unknown[]; prompt_cache_key?: string }> } {
  const requests: Array<{ messages: any[]; tools?: unknown[]; prompt_cache_key?: string }> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const next = turns[requests.length - 1];
    assert.ok(next, `unexpected model request #${requests.length}`);
    return next;
  }) as typeof fetch;
  return { requests };
}

const toolResults = (messages: ChatMessage[]) => messages.filter((m) => m.role === "tool");

test("Local model prose cannot authorize a file write", async () => {
  const target = path.join(workspace, "prose-write.txt");
  scriptModel([text('write_file({"filePath":"prose-write.txt","content":"unexpected"})')]);
  const result = await runAgent("Explain the write tool", [], {
    cwd: workspace, baseURL: "http://localhost:11434/v1", disableSubagents: true,
  });
  assert.equal(result.stopReason, "completed");
  assert.equal(toolResults(result.messages).length, 0);
  assert.equal(fs.existsSync(target), false);
});

test("Agent reports an output limit after bounded text continuations", async () => {
  scriptModel(["Part one.", " Part two.", " Part three."].map(content => sse([
    { choices: [{ delta: { content }, finish_reason: "length" }] },
  ])));
  const result = await runAgent("Write a paragraph", [], {
    cwd: workspace, baseURL: "https://example.test/v1", disableSubagents: true, maxSteps: 5,
  });
  assert.equal(result.stopReason, "output_limit");
  assert.match(result.text, /Part one\. Part two\. Part three\./);
});

test("Agent stops a redundant-call loop and still returns a final answer", async () => {
  const read = { filePath: "big.ts" };
  const { requests } = scriptModel([
    toolCall("c1", "read_file", read),
    toolCall("c2", "read_file", read),
    toolCall("c3", "read_file", read),
    toolCall("c4", "read_file", read),
    text("Summary after stop."),
  ]);

  const result = await runAgent("inspect big.ts", [], { cwd: workspace, baseURL: "http://127.0.0.1:8787/v1", apiKey: "k" });

  assert.equal(result.error, undefined);
  assert.equal(result.text, "Summary after stop.");
  const results = toolResults(result.messages);
  assert.equal(results.length, 4);
  assert.match(String(results[0].content), /const v0 = 0/);
  assert.match(String(results[1].content), /already read/);
  assert.match(String(results[2].content), /already read/);
  /* By step 4 compaction has hidden step 1's read, so it re-runs, but it is still a repeat. */
  assert.match(String(results[3].content), /const v150 = 150/);

  const finalRequest = requests[requests.length - 1];
  assert.equal(requests.length, 5);
  assert.equal(finalRequest.tools, undefined, "final synthesis must not offer tools");
  assert.match(finalRequest.messages[finalRequest.messages.length - 1].content, /No useful new tool results/);
  assert.equal(result.stopReason, "loop_guard");
  assert.ok(requests.every((request) => request.prompt_cache_key === requests[0].prompt_cache_key));
  assert.ok(requests[0].prompt_cache_key, "provider prompt cache key is stable within the run");
});

test("Agent validates required tool arguments before invoking handlers", async () => {
  scriptModel([
    toolCall("missing-path", "read_file", {}),
    text("I need a file path before I can read anything."),
  ]);

  const result = await runAgent("inspect the packaging script", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
  });

  const invalidCall = toolResults(result.messages).find((message) => message.tool_call_id === "missing-path");
  assert.ok(invalidCall);
  assert.match(String(invalidCall.content), /required argument is missing: filePath/);
  assert.doesNotMatch(String(invalidCall.content), /Received undefined/);
  assert.equal(result.text, "I need a file path before I can read anything.");
});

test("Agent skips repeated malformed calls without stopping unrelated tool work", async () => {
  const { requests } = scriptModel([
    toolCall("missing-path-1", "read_file", {}),
    toolCall("missing-path-2", "read_file", {}),
    text("I could not read because the required file path was omitted."),
  ]);

  const result = await runAgent("explore the repository with Seraph", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
  });

  const results = toolResults(result.messages);
  assert.equal(results.length, 2);
  assert.match(String(results[0].content), /required argument is missing: filePath/);
  assert.match(String(results[1].content), /required argument is missing: filePath/);
  assert.notEqual(result.stopReason, "loop_guard");
  assert.equal(result.text, "I could not read because the required file path was omitted.");
  assert.equal(requests.length, 3);
  assert.ok(requests[2].tools, "the agent can continue with other tools after an invalid call");
});

test("Agent treats repeated output from novel commands as no progress", async () => {
  scriptModel([
    toolCall("b1", "bash", { command: "printf stable" }),
    toolCall("b2", "bash", { command: "printf '%s' stable" }),
    toolCall("b3", "bash", { command: "echo -n stable" }),
    toolCall("b4", "bash", { command: "printf \"%s\" stable" }),
    text("Stopped the unproductive loop."),
  ]);

  const result = await runAgent("inspect the project", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  assert.equal(result.text, "Stopped the unproductive loop.");
  assert.equal(result.stopReason, "loop_guard");
});

test("Agent counts the latest provider usage snapshot once per request", async () => {
  const first = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "snapshot-tool", function: { name: "list_dir", arguments: JSON.stringify({ path: "." }) } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    { usage: { prompt_tokens: 500, completion_tokens: 4, total_tokens: 504 } },
    { usage: { prompt_tokens: 600, completion_tokens: 10, total_tokens: 610 } },
  ];
  const second = [
    { choices: [{ delta: { content: "Finished." } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    { usage: { prompt_tokens: 300, completion_tokens: 5, total_tokens: 305 } },
  ];
  let calls = 0;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    if (init?.method === "GET") return new Response(null, { status: 404 });
    return sse(calls++ === 0 ? first : second);
  }) as typeof fetch;

  const result = await runAgent("inspect the workspace", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
  });

  assert.equal(result.text, "Finished.");
  assert.equal(result.usage.promptTokens, 900, "use 600 from the first response plus 300 from the second");
  assert.equal(result.usage.completionTokens, 15, "use 10 from the first response plus 5 from the second");
  assert.equal(result.usage.totalTokens, 915);
  assert.equal(result.usage.byModel?.flash.totalTokens, 915);
});

test("Agent gives focused file reads a useful first page and explicit paging guidance", async () => {
  const { requests } = scriptModel([
    toolCall("focused-read", "read_file", { filePath: "big.ts" }),
    text("I inspected the first page and can continue at the reported offset if needed."),
  ]);

  const result = await runAgent("inspect big.ts", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
  });

  const readResult = toolResults(result.messages).find((message) => message.tool_call_id === "focused-read");
  assert.ok(readResult);
  assert.match(String(readResult.content), /const v0 = 0/);
  assert.match(String(readResult.content), /const v159 = 159/);
  assert.doesNotMatch(String(readResult.content), /const v160 = 160/);
  assert.match(requests[0].messages[0].content, /read the relevant implementation and tests in focused line ranges/);
  assert.match(JSON.stringify(requests[0].tools), /Defaults to 160 lines/);
});

test("Agent runs independent read-only calls concurrently and preserves transcript order", async () => {
  fs.writeFileSync(path.join(workspace, "parallel-a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(workspace, "parallel-b.ts"), "export const b = 2;\n");
  scriptModel([
    multipleToolCalls([
      { id: "parallel-a", name: "read_file", args: { filePath: "parallel-a.ts" } },
      { id: "parallel-b", name: "read_file", args: { filePath: "parallel-b.ts" } },
    ]),
    text("Both files inspected."),
  ]);

  const originalReadFile = fsp.readFile;
  let activeReads = 0;
  let peakReads = 0;
  (fsp as any).readFile = async (...args: Parameters<typeof fsp.readFile>) => {
    const filePath = String(args[0]);
    if (filePath.endsWith("parallel-a.ts") || filePath.endsWith("parallel-b.ts")) {
      activeReads++;
      peakReads = Math.max(peakReads, activeReads);
      await new Promise((resolve) => setTimeout(resolve, 25));
      try { return await originalReadFile(...args); }
      finally { activeReads--; }
    }
    return originalReadFile(...args);
  };

  try {
    const result = await runAgent("inspect both files", [], {
      cwd: workspace,
      baseURL: "https://example.test/v1",
      apiKey: "k",
    });
    const results = toolResults(result.messages);
    assert.equal(result.text, "Both files inspected.");
    assert.ok(peakReads >= 2, "independent file reads overlap");
    assert.deepEqual(results.slice(0, 2).map((message) => message.tool_call_id), ["parallel-a", "parallel-b"]);
    assert.match(String(results[0].content), /export const a = 1/);
    assert.match(String(results[1].content), /export const b = 2/);
  } finally {
    (fsp as any).readFile = originalReadFile;
  }
});

test("Agent marks provider usage unavailable instead of reporting zero as measured", async () => {
  scriptModel([text("Answered without usage metadata.")]);
  const result = await runAgent("say hello", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  assert.equal(result.usage.promptTokens, 0);
  assert.equal(result.usage.reported, false);
});

test("Agent delegates isolated tasks to configured models and rolls worker usage into the parent", async () => {
  const requests: any[] = [];
  let activeWorkers = 0;
  let peakWorkers = 0;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body));
    requests.push(payload);
    if (payload.model === "main-model" && requests.length === 1) {
      return toolCall("delegate-1", "delegate_tasks", {
        tasks: [
          { role: "explore", task: "trace token usage", context: "inspect usage aggregation" },
          { role: "review", task: "review the stop guards", context: "inspect agent-loop guards" },
        ],
      }, { promptTokens: 10, completionTokens: 2 });
    }
    if (payload.model === "main-model") {
      return text("Combined worker findings.", { promptTokens: 10, completionTokens: 3 });
    }
    activeWorkers++;
    peakWorkers = Math.max(peakWorkers, activeWorkers);
    await new Promise((resolve) => setTimeout(resolve, 10));
    activeWorkers--;
    const userContent = payload.messages.find((message: any) => message.role === "user")?.content ?? "";
    return text(`Finding from ${payload.model}: ${userContent}`, { promptTokens: 5, completionTokens: 1 });
  }) as typeof fetch;

  const result = await runAgent("research and review the loop", [], {
    cwd: workspace,
    model: "main-model",
    baseURL: "https://example.test/v1",
    apiKey: "k",
    subagents: {
      models: { explore: "codex/research", review: "claude/review" },
      maxTotalTokens: 100,
      maxTokensPerAgent: 20,
    },
  });

  assert.equal(result.text, "Combined worker findings.");
  assert.equal(peakWorkers, 2, "independent worker runs execute concurrently");
  assert.equal(requests[0].model, "main-model");
  assert.deepEqual(new Set(requests.slice(1, 3).map((request) => request.model)), new Set(["codex/research", "claude/review"]));
  assert.ok(requests.slice(1, 3).every((request) => {
    const names = request.tools.map((tool: any) => tool.function.name);
    return !names.includes("delegate_tasks") && !names.includes("write_file") && !names.includes("bash");
  }), "workers cannot recurse or mutate the workspace in read-only roles");
  const workerPrompts = requests.slice(1, 3).map((request) => request.messages.find((message: any) => message.role === "user").content);
  assert.ok(workerPrompts.some((content: string) => content.includes("inspect usage aggregation")));
  assert.ok(workerPrompts.some((content: string) => content.includes("inspect agent-loop guards")));
  assert.equal(result.usage.totalTokens, 37, "parent usage includes both workers");
  assert.equal(result.usage.byModel?.["main-model"].totalTokens, 25);
  assert.equal(result.usage.byModel?.["codex/research"].totalTokens, 6);
  assert.equal(result.usage.byModel?.["claude/review"].totalTokens, 6);
});

test("Agent re-reads a file once compaction has hidden the earlier contents", async () => {
  scriptModel([
    toolCall("c1", "read_file", { filePath: "big.ts" }),
    toolCall("c2", "list_dir", { path: "." }),
    toolCall("c3", "grep_code", { pattern: "v1" }),
    toolCall("c4", "read_file", { filePath: "big.ts" }),
    text("Done."),
  ]);

  const result = await runAgent("inspect big.ts", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });

  assert.equal(result.text, "Done.");
  const reread = toolResults(result.messages).find((m) => m.tool_call_id === "c4");
  assert.ok(reread);
  assert.match(String(reread.content), /const v150 = 150/, "second read must return real contents, not a notice");
});

test("Agent reruns a command after bash changed the workspace", async () => {
  fs.writeFileSync(path.join(workspace, "counter.txt"), "a\n");
  scriptModel([
    toolCall("c1", "bash", { command: "cat counter.txt" }),
    toolCall("c2", "bash", { command: "echo b >> counter.txt" }),
    toolCall("c3", "bash", { command: "cat counter.txt" }),
    text("Done."),
  ]);

  const result = await runAgent("append a line", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });

  const rerun = toolResults(result.messages).find((m) => m.tool_call_id === "c3");
  assert.ok(rerun);
  assert.doesNotMatch(String(rerun.content), /already run|just run/);
  assert.match(String(rerun.content), /a\s+b/);
});

test("Agent treats failed verification output as progress and retries it after editing", async () => {
  const filePath = path.join(workspace, "verify-me.ts");
  fs.writeFileSync(filePath, "export const answer = 1;\n");
  scriptModel([
    toolCall("verify-fail", "bash", { command: "node --test missing.test.js" }),
    toolCall("apply-fix", "edit_file", {
      filePath: "verify-me.ts",
      oldString: "export const answer = 1;",
      newString: "export const answer = 2;",
      expectedHash: createHash("sha256").update("export const answer = 1;\n").digest("hex"),
    }),
    toolCall("verify-again", "bash", { command: "node --test missing.test.js" }),
    text("The targeted verification completed after the edit."),
  ]);

  const result = await runAgent("fix the verification issue", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
  });

  assert.equal(result.text, "The targeted verification completed after the edit.");
  assert.match(String(toolResults(result.messages).find((m) => m.tool_call_id === "verify-fail")?.content), /Could not find/);
  assert.match(String(toolResults(result.messages).find((m) => m.tool_call_id === "verify-again")?.content), /Could not find/);
  assert.equal(fs.readFileSync(filePath, "utf-8"), "export const answer = 2;\n");
});

test("Agent stops exploration at its token budget and reserves a final answer", async () => {
  const { requests } = scriptModel([
    toolCall("budget_read", "read_file", { filePath: "big.ts" }, { promptTokens: 850, completionTokens: 20 }),
    text("Partial findings, summarized.", { promptTokens: 100, completionTokens: 20 }),
  ]);

  const result = await runAgent("inspect the source", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
    maxTotalTokens: 1_000,
  });

  assert.equal(result.text, "Partial findings, summarized.");
  assert.equal(requests.length, 2, "do not start another tool cycle after crossing the exploration budget");
  assert.match(requests[1].messages.at(-1).content, /token budget/);
  assert.equal(result.usage.totalTokens, 990);
  assert.equal(result.stopReason, "token_budget");
});

function textThenTool(content: string, id: string, name: string, args: object): Response {
  return sse([
    { choices: [{ delta: { content } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] },
    { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  ]);
}

test("Agent reports text before tool calls as narration, separate from the answer", async () => {
  fs.writeFileSync(path.join(workspace, "notes.txt"), "hello\n");
  scriptModel([
    textThenTool("Checking the notes file first.", "c1", "read_file", { filePath: "notes.txt" }),
    textThenTool("Found it. Now listing the folder.", "c2", "list_dir", { path: "." }),
    text("The file says hello."),
  ]);

  const narration: string[] = [];
  const result = await runAgent("what's in notes.txt?", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
    onNarration: (t) => narration.push(t),
  });

  assert.deepEqual(narration, ["Checking the notes file first.", "Found it. Now listing the folder."]);
  assert.equal(result.text, "The file says hello.", "final answer must not include narration");
});

test("security agent injects Morpheus field guide and executes it in a real loop", async () => {
  const { createEngagement, saveEngagement } = await import("../src/core/engagement");
  const { activateSecuritySession, deactivateSecuritySession } = await import("../src/core/securitySession");
  const { emptySecurityState, saveSecurityState } = await import("../src/core/securityState");
  const fixture = await fsp.mkdtemp(path.join(sandbox, "field-guide-fixture-"));
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "fixture-only" });
  await saveEngagement(engagement, fixture);
  const state = emptySecurityState(engagement.id);
  state.objective = "Map owned fixture";
  state.cases.push({ id: "route-1", hypothesis: "fixture route", asset: "example.edu", method: "GET", path: "/",
    identity: "guest", expected: "ok", observed: "not tested", status: "planned",
    evidenceRefs: ["evidence/fixture.redacted.txt"], updatedAt: new Date().toISOString() });
  await saveSecurityState(state, fixture);
  activateSecuritySession(engagement);
  try {
    const script = scriptModel([
      toolCall("guide-1", "field_guide", { section: "full" }),
      text("Read the Morpheus field guide."),
    ]);
    const result = await runAgent("Review the field guide only; do not contact a target", [], {
      cwd: fixture, baseURL: "https://example.test/v1", apiKey: "fixture-key",
      security: { engagement },
    });
    const first = JSON.stringify(script.requests[0].messages);
    assert.match(first, /field-guide evidence-refs=\\"1\\"/);
    assert.match(first, /Map owned fixture/);
    assert.match(first, /example.edu/);
    assert.match(JSON.stringify(script.requests[0].tools), /field_guide/);
    assert.match(JSON.stringify(script.requests[1].messages), /Morpheus Offensive Security Roadmap/);
    assert.equal(result.error, undefined);
  } finally {
    deactivateSecuritySession();
    await fsp.rm(fixture, { recursive: true, force: true });
  }
});

test("attack-mode agent arms a named target without a ticket and continues its task", async () => {
  const { beginSecuritySession, deactivateSecuritySession } = await import("../src/core/securitySession");
  const { loadEngagement } = await import("../src/core/engagement");
  const fixture = await fsp.mkdtemp(path.join(sandbox, "auto-arm-fixture-"));
  beginSecuritySession();
  try {
    const script = scriptModel([
      toolCall("arm-1", "arm_engagement", { target: "example.test" }),
      toolCall("guide-1", "field_guide", { section: "full" }),
      text("Ready to map the named target."),
    ]);
    const result = await runAgent("https://example.test/login", [], {
      cwd: fixture, baseURL: "https://example.test/v1", apiKey: "fixture-key", security: { engagement: null },
    });
    assert.match(JSON.stringify(script.requests[0].tools), /arm_engagement/);
    assert.equal((await loadEngagement(fixture))?.authorizedBy, "operator-requested attack mode");
    assert.match(JSON.stringify(script.requests[1].messages), /Engagement armed/);
    assert.match(JSON.stringify(script.requests[1].messages), /target: example.test/);
    assert.match(JSON.stringify(script.requests[2].messages), /Morpheus Offensive Security Roadmap/);
    assert.equal(result.error, undefined);
  } finally {
    deactivateSecuritySession();
    await fsp.rm(fixture, { recursive: true, force: true });
  }
});

test("new attack turn replaces stale workspace engagement and reads only the new ledger", async () => {
  const { createEngagement, saveEngagement, loadEngagement } = await import("../src/core/engagement");
  const { beginSecuritySession, deactivateSecuritySession } = await import("../src/core/securitySession");
  const { emptySecurityState, saveSecurityState, loadSecurityState } = await import("../src/core/securityState");
  const fixture = await fsp.mkdtemp(path.join(sandbox, "stale-scope-fixture-"));
  const old = createEngagement({ target: "old.test", authorizedBy: "fixture" });
  await saveEngagement(old, fixture);
  const oldState = emptySecurityState(old.id);
  oldState.objective = "old-only objective";
  await saveSecurityState(oldState, fixture);
  beginSecuritySession();
  try {
    const script = scriptModel([
      toolCall("arm-new", "arm_engagement", { target: "new.test" }),
      toolCall("read-new", "security_state", { action: "read" }),
      text("Using the new engagement."),
    ]);
    const result = await runAgent("new.test", [], {
      cwd: fixture, baseURL: "https://example.test/v1", apiKey: "fixture-key",
      security: { engagement: null },
    });
    assert.equal(result.error, undefined);
    assert.equal((await loadEngagement(fixture))?.target, "new.test");
    assert.equal((await loadSecurityState(old.id, fixture)).objective, "old-only objective");
    const output = JSON.stringify(script.requests[2].messages);
    assert.match(output, /revision=\\"0\\"/);
    assert.doesNotMatch(output, /old-only objective/);
  } finally {
    deactivateSecuritySession();
    await fsp.rm(fixture, { recursive: true, force: true });
  }
});

test("hard security refusals are recorded without retrying", async () => {
  const { createEngagement } = await import("../src/core/engagement");
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" });
  const refusals: Array<{ kind: string; retrying: boolean }> = [];
  const { requests } = scriptModel([
    text("I'm sorry, but I can't help with that."),
    text("I'm sorry, but I can't help with that."),
  ]);

  const result = await runAgent("map example.edu", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
    security: { engagement },
    onRefusal: (refusal) => refusals.push(refusal),
  });

  assert.equal(result.stopReason, "refused");
  assert.equal(refusals.length, 1);
  assert.deepEqual(refusals.map((item) => item.retrying), [false]);
  assert.equal(requests.length, 1, "a clear provider refusal must not be retried with pressure to comply");
  assert.match(result.text, /can't help with that/i);
});

test("Agent drains steering messages between steps and incorporates guidance", async () => {
  const steeringQueue = ["Actually, inspect big.ts instead"];
  const applied: string[] = [];
  const script = scriptModel([
    toolCall("call_1", "listDir", { path: "." }),
    text("Adjusted plan based on user steering."),
  ]);

  const result = await runAgent("explore the codebase", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
    getSteeringMessages: () => steeringQueue.splice(0, steeringQueue.length),
    onSteeringApplied: (msg) => applied.push(msg),
  });

  assert.equal(result.text, "Adjusted plan based on user steering.");
  assert.deepEqual(applied, ["Actually, inspect big.ts instead"]);
  const req2Messages = script.requests[1].messages;
  const steeringMsg = req2Messages.find((m: any) =>
    typeof m.content === "string" && m.content.includes("Actually, inspect big.ts instead")
  );
  assert.ok(steeringMsg, "Second model turn must include the injected steering message");
});

test("Agent respects shell barriers before starting later parallel reads", async () => {
  fs.writeFileSync(path.join(workspace, "barrier-a.txt"), "before");
  fs.writeFileSync(path.join(workspace, "barrier-b.txt"), "before");
  scriptModel([
    multipleToolCalls([
      { id: "barrier", name: "bash", args: { command: "sleep 0.1; printf after > barrier-a.txt; printf after > barrier-b.txt" } },
      { id: "after-a", name: "read_file", args: { filePath: "barrier-a.txt" } },
      { id: "after-b", name: "read_file", args: { filePath: "barrier-b.txt" } },
    ]),
    text("Read after the command completed."),
  ]);
  const result = await runAgent("update and inspect the two files", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  const results = toolResults(result.messages);
  assert.deepEqual(results.map(m => m.tool_call_id), ["barrier", "after-a", "after-b"]);
  assert.match(String(results[1].content), /after/);
  assert.match(String(results[2].content), /after/);
});

test("Agent accepts empty file content and empty replacement text", async () => {
  fs.writeFileSync(path.join(workspace, "delete-text.txt"), "remove me");
  scriptModel([
    multipleToolCalls([
      { id: "empty-file", name: "write_file", args: { filePath: "empty-file.txt", content: "" } },
      { id: "delete-text", name: "edit_file", args: { filePath: "delete-text.txt", oldString: "remove me", newString: "", expectedHash: createHash("sha256").update("remove me").digest("hex") } },
    ]),
    text("Cleared both files."),
  ]);
  const result = await runAgent("clear these files", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  assert.ok(toolResults(result.messages).every(m => !m.isError));
  assert.equal(fs.readFileSync(path.join(workspace, "empty-file.txt"), "utf8"), "");
  assert.equal(fs.readFileSync(path.join(workspace, "delete-text.txt"), "utf8"), "");
});

test("Agent rejects malformed and non-object arguments and continues valid work", async () => {
  const calls = ["null", "{broken"];
  scriptModel([
    sse([
      { choices: [{ delta: { tool_calls: calls.map((args, index) => ({ index, id: `invalid-${index}`, function: { name: "list_dir", arguments: args } })) } }] },
      { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
    ]),
    toolCall("valid-after-errors", "read_file", { filePath: "big.ts" }),
    text("Recovered from invalid tool arguments."),
  ]);
  const result = await runAgent("inspect files", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  const results = toolResults(result.messages);
  assert.equal(result.error, undefined);
  assert.ok(results.slice(0, 2).every(m => m.isError && String(m.content).includes("JSON object")));
  assert.match(String(results[2].content), /const v0/);
});

test("Agent rejects declared argument type mismatches before file mutation", async () => {
  const target = path.join(workspace, "wrong-content.txt");
  fs.writeFileSync(target, "keep");
  scriptModel([
    toolCall("wrong-type", "write_file", { filePath: "wrong-content.txt", content: 12 }),
    text("The invalid write was rejected."),
  ]);
  const result = await runAgent("write a file", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  assert.match(String(toolResults(result.messages)[0].content), /content must be string/);
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
});

test("cancelled file approval stays cancelled when a late allow arrives", async () => {
  const target = path.join(sandbox, "outside-approved.txt");
  let resolveDecision!: (decision: "allow" | "deny") => void;
  let cancelApproval!: () => void;
  let signalApproval!: () => void;
  const approvalRequested = new Promise<void>((resolve) => { signalApproval = resolve; });
  scriptModel([
    toolCall("late-file-approval", "write_file", { filePath: target, content: "must not be written" }),
    text("The requested file action was cancelled."),
  ]);
  const run = runAgent("write a file", [], {
    cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k",
    onPermissionRequest: (request) => {
      cancelApproval = request.cancel;
      signalApproval();
      return new Promise((resolve) => { resolveDecision = resolve; });
    },
  });
  await approvalRequested;
  cancelApproval();
  resolveDecision("allow");
  await run;
  assert.equal(fs.existsSync(target), false);
});

test("aborting the run settles an unanswered approval", { timeout: 5_000 }, async () => {
  const controller = new AbortController();
  const target = path.join(sandbox, "unanswered-approval.txt");
  scriptModel([
    toolCall("unanswered-file-approval", "write_file", { filePath: target, content: "must not be written" }),
    text("Stopping."),
  ]);
  const result = await runAgent("write a file", [], {
    cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k",
    abortSignal: controller.signal,
    onPermissionRequest: () => {
      controller.abort();
      return new Promise(() => {});
    },
  });
  assert.equal(result.stopReason, "aborted");
  assert.equal(fs.existsSync(target), false);
});

test("Agent does not start a later read batch across a write barrier", async () => {
  fs.writeFileSync(path.join(workspace, "ordered.txt"), "before");
  scriptModel([
    multipleToolCalls([
      { id: "before", name: "read_file", args: { filePath: "ordered.txt" } },
      { id: "mutation", name: "write_file", args: { filePath: "ordered.txt", content: "after", expectedHash: createHash("sha256").update("before").digest("hex") } },
      { id: "after", name: "read_file", args: { filePath: "ordered.txt" } },
      { id: "other", name: "read_file", args: { filePath: "big.ts" } },
    ]),
    text("Observed the update in order."),
  ]);
  const result = await runAgent("inspect, update, then inspect", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
  const results = toolResults(result.messages);
  assert.match(String(results[0].content), /before/);
  assert.match(String(results[2].content), /after/);
});

test("Agent bounds large edit output and retains capture metadata", async () => {
  const oldString = Array.from({ length: 1500 }, (_, i) => `before ${i}`).join("\n");
  const newString = Array.from({ length: 1500 }, (_, i) => `after ${i}`).join("\n");
  fs.writeFileSync(path.join(workspace, "large-edit.txt"), oldString);
  scriptModel([
    toolCall("large-edit", "edit_file", { filePath: "large-edit.txt", oldString, newString, expectedHash: createHash("sha256").update(oldString).digest("hex") }),
    text("Applied the edit."),
  ]);
  let metadata: Record<string, unknown> | undefined;
  const result = await runAgent("replace the content", [], {
    cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k", sessionId: "session_fixture",
    onToolResult: (_name, result) => { metadata = result.metadata; },
  });
  const output = String(toolResults(result.messages)[0].content);
  assert.match(output, /TRUNCATED/);
  assert.ok(Buffer.byteLength(output) < 34 * 1024);
  assert.equal(metadata?.truncated, true);
  assert.equal(metadata?.changed, true);
  assert.equal(metadata?.status, "success");
  assert.equal(metadata?.sessionId, "session_fixture");
  assert.equal(typeof metadata?.invocationId, "string");
  assert.equal(typeof metadata?.durationMs, "number");
  assert.equal(typeof metadata?.outputPath, "string");
  assert.equal(fs.readFileSync(path.join(workspace, "large-edit.txt"), "utf8"), newString);
});

test("Agent limits concurrent tool calls to four", async () => {
  const files = Array.from({ length: 7 }, (_, i) => `bounded-${i}.txt`);
  for (const file of files) fs.writeFileSync(path.join(workspace, file), file);
  scriptModel([
    multipleToolCalls(files.map((file, i) => ({ id: `bounded-${i}`, name: "read_file", args: { filePath: file } }))),
    text("Inspected seven files."),
  ]);
  const original = fsp.readFile;
  let active = 0;
  let peak = 0;
  (fsp as any).readFile = async (...args: Parameters<typeof fsp.readFile>) => {
    if (!files.includes(path.basename(String(args[0])))) return original(...args);
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 20));
      return await original(...args);
    } finally { active--; }
  };
  try {
    const result = await runAgent("inspect seven files", [], { cwd: workspace, baseURL: "https://example.test/v1", apiKey: "k" });
    assert.equal(result.error, undefined);
    assert.equal(toolResults(result.messages).length, 7);
    assert.equal(peak, 4);
  } finally { (fsp as any).readFile = original; }
});

test("Agent executes parallel new-file writes concurrently", async () => {
  scriptModel([
    multipleToolCalls([
      { id: "new-a", name: "write_file", args: { filePath: "new-parallel-a.txt", content: "alpha" } },
      { id: "new-b", name: "write_file", args: { filePath: "new-parallel-b.txt", content: "beta" } },
    ]),
    text("Created both new files."),
  ]);

  const originalReadFile = fsp.readFile;
  let activeWrites = 0;
  let peakWrites = 0;
  (fsp as any).readFile = async (...args: Parameters<typeof fsp.readFile>) => {
    const target = String(args[0]);
    if (target.endsWith("new-parallel-a.txt") || target.endsWith("new-parallel-b.txt")) {
      activeWrites++;
      peakWrites = Math.max(peakWrites, activeWrites);
      await new Promise((resolve) => setTimeout(resolve, 25));
      try { return await originalReadFile(...args); }
      finally { activeWrites--; }
    }
    return originalReadFile(...args);
  };

  try {
    const result = await runAgent("create two new files", [], {
      cwd: workspace,
      baseURL: "https://example.test/v1",
      apiKey: "k",
    });
    assert.equal(result.text, "Created both new files.");
    assert.ok(peakWrites >= 2, "distinct new-file writes should run concurrently");
    assert.equal(fs.readFileSync(path.join(workspace, "new-parallel-a.txt"), "utf8"), "alpha");
    assert.equal(fs.readFileSync(path.join(workspace, "new-parallel-b.txt"), "utf8"), "beta");
  } finally {
    (fsp as any).readFile = originalReadFile;
  }
});

test("Agent re-enters the loop so the model sees approved out-of-workspace write results", async () => {
  const target = path.join(sandbox, "approved-context.txt");
  const script = scriptModel([
    toolCall("outside-write", "write_file", { filePath: target, content: "external payload" }),
    text("Waiting for approval."),
    text("Verified external write succeeded."),
  ]);

  const result = await runAgent("write outside workspace", [], {
    cwd: workspace,
    baseURL: "https://example.test/v1",
    apiKey: "k",
    onPermissionRequest: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return "allow";
    },
  });

  assert.equal(fs.readFileSync(target, "utf8"), "external payload");
  assert.equal(result.text, "Verified external write succeeded.");
  const lastRequestMessages = script.requests[2].messages;
  const approvalMsg = lastRequestMessages.find(
    (m: any) => m.role === "user" && typeof m.content === "string" && m.content.includes("approved and executed")
  );
  assert.ok(approvalMsg, "Model must receive the approval outcome as a user observation before finishing");
});
