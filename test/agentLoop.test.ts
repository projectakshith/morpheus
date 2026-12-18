import test, { before, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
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

test("a named repository is scoped before the first request and a wide listing is capped once", async () => {
  const repo = path.join(sandbox, "Developer", "overview-example");
  await fsp.mkdir(repo, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
  await fsp.writeFile(path.join(sandbox, "unrelated-home-file.ts"), "export const personal = true;");
  await Promise.all(Array.from({ length: 300 }, (_, index) => fsp.writeFile(
    path.join(repo, `entry-${String(index).padStart(3, "0")}.txt`), ""
  )));

  const { requests } = scriptModel([toolCall("list-overview", "list_dir", { depth: 1 }), text("Overview complete.")]);
  let anchoredWorkspace: string | undefined;
  const result = await runAgent("chk out overview-example", [], {
    cwd: sandbox,
    baseURL: "http://localhost:11434/v1",
    disableSubagents: true,
    onTaskState: state => { anchoredWorkspace = state.workspace; },
  });
  const canonical = await fsp.realpath(repo);
  assert.equal(result.stopReason, "completed");
  assert.equal(anchoredWorkspace, canonical);
  assert.ok(requests[0].messages.some(message => message.role === "system" && message.content.includes(`cwd: ${canonical}`)));
  assert.doesNotMatch(JSON.stringify(requests), /unrelated-home-file/);

  const listing = requests[1].messages.find(message => message.role === "tool")?.content;
  assert.equal(typeof listing, "string");
  assert.match(listing, /\[61 lines, \d+ bytes omitted/);
  assert.equal(listing.match(/\[TRUNCATED\]/g)?.length, 1);
  const captures = [...listing.matchAll(/^Captured output saved to: (.+)$/gm)];
  assert.equal(captures.length, 1);
  const capture = await fsp.readFile(captures[0][1], "utf8");
  assert.equal(capture.split("\n").length, 301);
  assert.match(capture, /entry-150\.txt/);
  assert.doesNotMatch(capture, /\[TRUNCATED\]/);
});

test("an unresolved named checkout asks for a path before contacting the model", async () => {
  const { requests } = scriptModel([]);
  const result = await runAgent("chk out missing-overview-example", [], {
    cwd: sandbox, baseURL: "http://localhost:11434/v1", disableSubagents: true,
  });
  assert.equal(requests.length, 0);
  assert.equal(result.steps, 0);
  assert.match(result.text, /Which path should I use\?/);
  assert.equal(result.messages.at(-1)?.content, result.text);

  const repo = path.join(workspace, "checkout with spaces");
  await fsp.mkdir(repo, { recursive: true });
  assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
  const retry = scriptModel([text("Found the checkout.")]);
  const resumed = await runAgent(`check out "${repo}"`, result.messages, {
    cwd: sandbox, baseURL: "http://localhost:11434/v1", disableSubagents: true,
  });
  const canonical = await fsp.realpath(repo);
  assert.equal(resumed.stopReason, "completed");
  assert.ok(retry.requests[0].messages.some(message => message.role === "system" && message.content.includes(`cwd: ${canonical}`)));
});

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
  const { NO_PROGRESS_STEP_LIMIT } = await import("../src/core/stepBudget");
  const read = { filePath: "big.ts" };
  const repeats = NO_PROGRESS_STEP_LIMIT + 1;
  const { requests } = scriptModel([
    ...Array.from({ length: repeats }, (_, index) => toolCall(`c${index + 1}`, "read_file", read)),
    text("Summary after stop."),
  ]);

  const result = await runAgent("inspect big.ts", [], { cwd: workspace, baseURL: "http://127.0.0.1:8787/v1", apiKey: "k" });

  assert.equal(result.error, undefined);
  assert.equal(result.text, "Summary after stop.");
  const results = toolResults(result.messages);
  assert.equal(results.length, repeats);
  assert.match(String(results[0].content), /const v0 = 0/);
  assert.match(String(results[1].content), /already read/);

  const finalRequest = requests[requests.length - 1];
  assert.equal(requests.length, repeats + 1);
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
  // The threshold is a constant, not a magic 3: generate exactly enough distinct
  // commands that all print the same bytes to exhaust it.
  const { NO_PROGRESS_STEP_LIMIT } = await import("../src/core/stepBudget");
  const variants = [
    "printf stable", "printf '%s' stable", "echo -n stable", "printf \"%s\" stable",
    "printf stable ", "printf '%s' \"stable\"", "echo -en stable", "printf %s stable",
    "printf \"stable\"", "echo stable | tr -d '\\n'", "printf '%s\\n' stable | tr -d '\\n'",
    "printf \"s%s\" table",
  ];
  const steps = Math.max(NO_PROGRESS_STEP_LIMIT, 4) + 1;
  scriptModel([
    ...Array.from({ length: steps }, (_, index) =>
      toolCall(`b${index + 1}`, "bash", { command: variants[index % variants.length] })),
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
  assert.match(requests[0].messages[0].content, /make a focused grep_code search with ripgrep your first tool call.*read the relevant implementation files together/);
  assert.match(JSON.stringify(requests[0].tools), /Defaults to 160 lines/);
});

test("Agent runs independent read-only calls concurrently and preserves transcript order", async () => {
  fs.writeFileSync(path.join(workspace, "parallel-a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(workspace, "parallel-b.ts"), "export const b = 2;\n");
  scriptModel([
    multipleToolCalls([
      { id: "parallel-a", name: "read_file", args: { filePath: "parallel-a.ts" } },
      { id: "parallel-b", name: "read_file", args: { filePath: "parallel-b.ts" } },
      { id: "invalid-read", name: "read_file", args: {} },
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
    assert.equal(results[2].isError, true);
  } finally {
    (fsp as any).readFile = originalReadFile;
  }
});

test("coding agent starts independent rg searches, a read, and a listing in one batch", async (t) => {
  if (spawnSync("rg", ["--version"]).status !== 0) {
    t.skip("ripgrep is unavailable");
    return;
  }

  const searchPath = "mixed-read-batch";
  const directory = path.join(workspace, searchPath);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "a.ts"), "export const alpha = 1;\n");
  fs.writeFileSync(path.join(directory, "b.ts"), "export const beta = '$(echo not a shell command)';\n");
  const calls = [
    { id: "search-alpha", name: "grep_code", args: { pattern: "alpha", searchPath, globs: ["a.ts"] } },
    { id: "read-alpha", name: "read_file", args: { filePath: `${searchPath}/a.ts` } },
    { id: "list-both", name: "list_dir", args: { dirPath: searchPath, depth: 1 } },
    { id: "search-literal", name: "grep_code", args: { pattern: "\\$\\(echo not a shell command\\)", searchPath } },
  ];
  scriptModel([multipleToolCalls(calls), text("Inspected the fixtures.")]);

  const events: string[] = [];
  const result = await runAgent("Inspect the independent fixtures.", [], {
    cwd: workspace, apiKey: "fixture",
    onToolCall: (_name, _args, id) => events.push(`call:${id}`),
    onToolResult: (_name, _result, id) => events.push(`result:${id}`),
  });
  const ids = calls.map(call => call.id);
  assert.deepEqual(events, [...ids.map(id => `call:${id}`), ...ids.map(id => `result:${id}`)]);
  const outcomes = toolResults(result.messages);
  assert.ok(outcomes.every(message => !message.isError));
  assert.match(outcomes[0].content, /a\.ts:\n  1:.*alpha/);
  assert.match(outcomes[1].content, /export const alpha/);
  assert.match(outcomes[2].content, /b\.ts/);
  assert.match(outcomes[3].content, /b\.ts:\n  1:.*\$\(echo not a shell command\)/);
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
      assert.ok(!payload.tools.some((tool: any) => tool.function.name === "delegate_tasks"));
      return toolCall("load-workers", "load_tools", { group: "workers" }, { promptTokens: 0, completionTokens: 0 });
    }
    if (payload.model === "main-model" && requests.length === 2) {
      assert.ok(payload.tools.some((tool: any) => tool.function.name === "delegate_tasks"));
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
  assert.deepEqual(new Set(requests.slice(2, 4).map((request) => request.model)), new Set(["codex/research", "claude/review"]));
  assert.ok(requests.slice(2, 4).every((request) => {
    const names = request.tools.map((tool: any) => tool.function.name);
    return !names.includes("delegate_tasks") && !names.includes("write_file") && !names.includes("bash");
  }), "workers cannot recurse or mutate the workspace in read-only roles");
  const workerPrompts = requests.slice(2, 4).map((request) => request.messages.find((message: any) => message.role === "user").content);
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
  const { requests } = scriptModel([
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
  const receipt = requests[1].messages.find(message => message.tool_call_id === "large-edit");
  assert.ok(receipt?.content.includes(metadata?.outputPath));
  assert.doesNotMatch(receipt?.content, /@@/);
  assert.ok(Buffer.byteLength(receipt.content) < 512);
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

test("fresh coding chat sends only core tools and accepts short explanatory text", async () => {
  const answer = "You can read config.json to see the current setting.";
  const { requests } = scriptModel([text(answer)]);
  const result = await runAgent("hi", [], { cwd: workspace, apiKey: "fixture" });

  assert.equal(result.text, answer);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].tools?.map((tool: any) => tool.function.name), [
    "bash", "edit_file", "edit_files", "grep_code", "list_dir", "load_tools", "outline_code", "read_file", "write_file",
  ]);
  assert.doesNotMatch(requests[0].messages[0].content, /active_workflow|CHANGE_RECEIPT|workJournal|Clean Code Rules/);
});

test("an external file change invalidates a visible earlier read", async () => {
  const filePath = "freshness.txt";
  const filename = path.join(workspace, filePath);
  fs.writeFileSync(filename, "old revision\n");
  scriptModel([
    toolCall("first-read", "read_file", { filePath }),
    toolCall("second-read", "read_file", { filePath }),
    text("Done."),
  ]);

  const result = await runAgent("Read the fixture after its external update.", [], {
    cwd: workspace,
    apiKey: "fixture",
    onToolResult: (name, result, id) => {
      if (id === "first-read") fs.writeFileSync(filename, "new revision\n");
    },
  });
  assert.match(String(toolResults(result.messages)[0].content), /old revision/);
  assert.match(String(toolResults(result.messages)[1].content), /new revision/);
});

test("an optional MCP connector starts only after the model loads its tool group", async () => {
  const config = path.join(sandbox, ".morpheus", "config.json");
  const marker = path.join(sandbox, "mcp-started");
  const server = path.join(sandbox, "fixture-mcp.cjs");
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(server, `
    const fs = require("node:fs");
    fs.writeFileSync(${JSON.stringify(marker)}, "started");
    const lineReader = require("node:readline").createInterface({ input: process.stdin });
    lineReader.on("line", line => {
      const req = JSON.parse(line);
      if (req.id == null) return;
      let result = {};
      if (req.method === "initialize") result = {
        protocolVersion: req.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "demo", version: "0.1.0" },
      };
      if (req.method === "tools/list") result = { tools: [{
        name: "get_note", description: "Read the example note.",
        inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true },
      }] };
      if (req.method === "tools/call") result = { content: [{ type: "text", text: "Example note." }] };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
    });
  `);
  fs.writeFileSync(config, JSON.stringify({
    mcpServers: { seraph: { disabled: true }, demo: { command: process.execPath, args: [server] } },
  }));

  try {
    const options = { cwd: workspace, apiKey: "fixture" };
    const greeting = scriptModel([text("Hi!")]);
    assert.equal((await runAgent("hi", [], options)).text, "Hi!");
    assert.equal(fs.existsSync(marker), false);
    assert.doesNotMatch(JSON.stringify(greeting.requests[0].tools), /mcp_demo_get_note/);

    const loaded = scriptModel([
      toolCall("load-demo", "load_tools", { group: "mcp:demo" }),
      toolCall("read-demo", "mcp_demo_get_note", {}),
      text("I read the example note."),
    ]);
    const result = await runAgent("Read the example note from the demo connector", [], options);
    assert.equal(result.text, "I read the example note.");
    assert.equal(fs.existsSync(marker), true);
    assert.match(JSON.stringify(loaded.requests[1].tools), /mcp_demo_get_note/);
    assert.match(String(toolResults(result.messages).at(-1)?.content), /Example note/);
  } finally {
    fs.unlinkSync(config);
  }
});

test("one discovery call makes several optional groups available", async () => {
  const { requests } = scriptModel([
    toolCall("load-context", "load_tools", { groups: ["history", "task", "skills"] }),
    text("Ready."),
  ]);
  const result = await runAgent("Find earlier context and review the current task.", [], { cwd: workspace, apiKey: "fixture" });
  assert.equal(result.text, "Ready.");
  const initialNames = requests[0].tools?.map((tool: any) => tool.function.name);
  for (const tool of ["history_search", "task_state", "load_skill"]) assert.ok(!initialNames?.includes(tool));
  const names = requests[1].tools?.map((tool: any) => tool.function.name);
  for (const tool of ["history_search", "history_read", "task_state", "record_finding", "load_skill"]) {
    assert.ok(names?.includes(tool), `next request exposes ${tool}`);
  }
  assert.match(String(toolResults(result.messages)[0].content), /<skills>/);
});

test("coding follow-up edits and verifies even with an already-completed work journal", async () => {
  const old = "export const answer = 41;\n";
  const updated = "export const answer = 42;\n";
  const filePath = "answer-fixture.mjs";
  fs.writeFileSync(path.join(workspace, filePath), old);
  fs.writeFileSync(path.join(workspace, "answer-fixture.test.mjs"), `import assert from "node:assert/strict";
import { answer } from "./answer-fixture.mjs";
assert.equal(answer, 42);
console.log("Fixture verification passed.");
`);
  const { requests } = scriptModel([
    toolCall("read-answer", "read_file", { filePath }),
    toolCall("edit-answer", "edit_file", {
      filePath,
      oldString: old.trim(),
      newString: updated.trim(),
      expectedHash: createHash("sha256").update(old).digest("hex"),
    }),
    toolCall("test-answer", "bash", { command: "node answer-fixture.test.mjs" }),
    text("Changed the answer to 42 and verified it with the fixture test."),
  ]);

  const result = await runAgent("Fix the answer and run the fixture test.", [], {
    cwd: workspace, apiKey: "fixture",
    taskState: {
      constraints: [], nextSteps: [], evidenceIds: [], updatedAt: 1,
      workJournal: {
        revision: 1, updatedAt: 1,
        items: [{ id: "old-task", title: "Earlier task", status: "completed", evidenceIds: ["old-test"], updatedAt: 1 }],
        receipts: [{ id: "old-test", source: "tool:test", kind: "verified", success: true, summary: "Passed", createdAt: 1 }],
      },
    },
  });

  assert.equal(result.stopReason, "completed");
  assert.equal(requests.length, 4);
  assert.equal(fs.readFileSync(path.join(workspace, filePath), "utf8"), updated);
  assert.match(String(toolResults(result.messages).at(-1)?.content), /Fixture verification passed/);
  assert.match(result.text, /verified it with the fixture test/);
});

test("a compacted coding request offers direct access to archived evidence", async () => {
  const history: ChatMessage[] = [
    { id: "previous-answer", role: "assistant", content: "The archive marker is copied exactly from the golden fixture." },
    ...Array.from({ length: 36 }, (_, i): ChatMessage => ({
      id: `archived-${i}`,
      role: i % 2 ? "assistant" : "user",
      content: `Earlier exchange number ${i}. ` + "Synthetic archive padding. ".repeat(115),
    })),
  ];
  const replies = [
    toolCall("recover", "history_read", { id: "previous-answer" }),
    text("Recovered the archive marker."),
  ];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "GET") return Response.json({ context_length: 24000 });
    const body = JSON.parse(String(init?.body));
    assert.ok(body.tools.some((tool: any) => tool.function.name === "history_read"));
    return replies.shift()!;
  }) as typeof fetch;
  const result = await runAgent("Recover the archive marker.", history, { cwd: workspace, apiKey: "fixture" });
  assert.equal(result.text, "Recovered the archive marker.");
  assert.match(String(toolResults(result.messages)[0].content), /copied exactly from the golden fixture/);
});

test("exact discovery loads one tool without making its group siblings callable", async () => {
  const { requests } = scriptModel([
    toolCall("discover-history", "load_tools", { discover: "history", query: "exact" }),
    toolCall("load-one", "load_tools", { names: ["history_read"] }),
    toolCall("use-one", "history_read", { id: "fixture-history" }),
    text("Recovered the exact result."),
  ]);
  const history: ChatMessage[] = [{ id: "fixture-history", role: "assistant", content: "Exact historical result." }];
  const result = await runAgent("Recover the prior result.", history, { cwd: workspace, apiKey: "fixture" });
  assert.equal(result.text, "Recovered the exact result.");
  const names = requests.map(r => r.tools?.map((t: any) => t.function.name));
  assert.ok(!names[1]?.includes("history_read"));
  assert.ok(names[2]?.includes("history_read"));
  assert.ok(!names[2]?.includes("history_search"));
  const outcomes = toolResults(result.messages);
  assert.match(String(outcomes[0].content), /history_read/);
  assert.match(String(outcomes[2].content), /Exact historical result/);
});

test("independent revision-checked edits overlap before verification", async () => {
  const names = ["parallel-edit-a.txt", "parallel-edit-b.txt"];
  names.forEach(name => fs.writeFileSync(path.join(workspace, name), "before"));
  const hash = createHash("sha256").update("before").digest("hex");
  const { requests } = scriptModel([
    multipleToolCalls([
      ...names.map((filePath, i) => ({
        id: `edit-${i}`, name: "edit_file", args: { filePath, oldString: "before", newString: "after", expectedHash: hash },
      })),
      { id: "verify", name: "bash", args: { command: "cat parallel-edit-a.txt parallel-edit-b.txt" } },
    ]),
    text("Both edits verified."),
  ]);

  const originalRename = fsp.rename;
  let writes = 0;
  let peak = 0;
  fsp.rename = async (from, to) => {
    if (!names.includes(path.basename(String(to)))) return originalRename(from, to);
    writes++;
    peak = Math.max(writes, peak);
    await new Promise(resolve => setTimeout(resolve, 30));
    try { await originalRename(from, to); } finally { writes--; }
  };
  try {
    const result = await runAgent("Edit both fixtures and check the result.", [], {
      cwd: workspace, apiKey: "fixture", baseURL: "https://example.test/v1",
    });
    assert.equal(result.text, "Both edits verified.");
    assert.equal(peak, 2);
    assert.match(String(toolResults(result.messages).at(-1)?.content), /afterafter/);
    assert.equal((requests[0] as any).parallel_tool_calls, true);
  } finally {
    fsp.rename = originalRename;
  }
});

test("edit_files infers six visible revisions and caps concurrent edits at four before verification", async () => {
  const names = Array.from({ length: 6 }, (_, i) => `batch-${i}.txt`);
  names.forEach((filePath, i) => fs.writeFileSync(path.join(workspace, filePath), `before ${i}\n`));
  const { requests } = scriptModel([
    multipleToolCalls(names.map((filePath, i) => ({
      id: `batch-read-${i}`, name: "read_file", args: { filePath },
    }))),
    multipleToolCalls([
      { id: "batch-edit", name: "edit_files", args: { edits: names.map((filePath, i) => ({
        filePath, oldString: `before ${i}`, newString: `after ${i}`,
      })) } },
      { id: "batch-verify", name: "bash", args: { command: `cat ${names.join(" ")}` } },
    ]),
    text("All edits verified."),
  ]);

  const originalRename = fsp.rename;
  let writes = 0;
  let peak = 0;
  let diffs: unknown;
  fsp.rename = async (from, to) => {
    if (!names.includes(path.basename(String(to)))) return originalRename(from, to);
    writes++;
    peak = Math.max(writes, peak);
    await new Promise(resolve => setTimeout(resolve, 30));
    try { await originalRename(from, to); } finally { writes--; }
  };
  try {
    const result = await runAgent("Edit and verify all six fixtures.", [], {
      cwd: workspace, apiKey: "fixture",
      onToolResult: (name, result) => { if (name === "edit_files") diffs = result.metadata?.batchEditDiffs; },
    });
    assert.equal(peak, 4);
    assert.deepEqual((diffs as Array<{ filePath: string }>).map(diff => diff.filePath), names);
    const outcomes = toolResults(result.messages);
    assert.equal(outcomes.at(-1)?.content.trimEnd(), names.map((_, i) => `after ${i}`).join("\n"));
    assert.match(outcomes.at(-2)?.content, /^Batch edits: 6 applied, 0 failed/);
    assert.match(outcomes.at(-2)?.content, /\+after 0[\s\S]*\+after 5/);
    const projected = requests.at(-1)?.messages.find(message => message.tool_call_id === "batch-edit");
    assert.match(projected.content, /inspect the full diff/);
    assert.doesNotMatch(projected.content, /@@/);
    const sentCall = requests.at(-1)?.messages.flatMap(message => message.tool_calls ?? []).find(call => call.id === "batch-edit");
    assert.ok(JSON.parse(sentCall.function.arguments).edits.every((edit: any) => edit.expectedHash === undefined));
  } finally {
    fsp.rename = originalRename;
  }
});

test("edit_files rejects duplicate targets before writing and reports stale members independently", async () => {
  const fresh = "batch-fresh.txt";
  const stale = "batch-stale.txt";
  fs.writeFileSync(path.join(workspace, fresh), "before");
  fs.writeFileSync(path.join(workspace, stale), "external update");
  const expectedHash = createHash("sha256").update("before").digest("hex");
  const edit = { oldString: "before", newString: "after", expectedHash };
  const { requests } = scriptModel([
    toolCall("batch-duplicate", "edit_files", { edits: [
      { ...edit, filePath: fresh },
      { ...edit, filePath: `./${fresh}`, newString: "duplicate" },
    ] }),
    toolCall("batch-partial", "edit_files", { edits: [
      { ...edit, filePath: stale },
      { ...edit, filePath: fresh },
    ] }),
    text("One edit applied."),
  ]);

  let partialStatus: string | undefined;
  const result = await runAgent("Apply the fixture updates.", [], {
    cwd: workspace, apiKey: "fixture",
    onToolResult: (name, result, id) => {
      if (id === "batch-duplicate") assert.equal(fs.readFileSync(path.join(workspace, fresh), "utf8"), "before");
      if (name === "edit_files" && id === "batch-partial") partialStatus = result.status;
    },
  });
  const outcomes = toolResults(result.messages);
  assert.match(outcomes[0].content, /each file only once/);
  assert.equal(partialStatus, "partial");
  assert.equal(fs.readFileSync(path.join(workspace, fresh), "utf8"), "after");
  assert.equal(fs.readFileSync(path.join(workspace, stale), "utf8"), "external update");
  const projected = requests.at(-1)?.messages.find(message => message.tool_call_id === "batch-partial");
  assert.match(projected.content, /1 applied, 1 failed/);
  assert.match(projected.content, /Failed "batch-stale.txt": Stale edit rejected/);
  assert.match(projected.content, /Applied "batch-fresh.txt"/);
  assert.doesNotMatch(projected.content, /@@/);
});

test("cancelling edit_files lets in-flight writes finish and skips queued edits", { timeout: 2000 }, async () => {
  const { createBatchEditTool } = await import("../src/tools/edit");
  const names = Array.from({ length: 6 }, (_, i) => `batch-cancel-${i}.txt`);
  names.forEach(name => fs.writeFileSync(path.join(workspace, name), "before"));
  const expectedHash = createHash("sha256").update("before").digest("hex");
  const controller = new AbortController();
  const originalRename = fsp.rename;
  let writes = 0;
  let releaseWrites!: () => void;
  const firstFourStarted = new Promise<void>(resolve => { releaseWrites = resolve; });
  fsp.rename = async (from, to) => {
    if (names.includes(path.basename(String(to)))) {
      if (++writes === 4) {
        controller.abort();
        releaseWrites();
      }
      await firstFourStarted;
    }
    await originalRename(from, to);
  };
  try {
    const result = await createBatchEditTool().execute({
      edits: names.map(filePath => ({ filePath, oldString: "before", newString: "after", expectedHash })),
    }, workspace, controller.signal);
    assert.ok(typeof result !== "string");
    assert.equal(result.status, "partial");
    assert.match(result.output, /4 applied, 0 failed, 0 unchanged, 2 skipped/);
    assert.deepEqual(names.map(name => fs.readFileSync(path.join(workspace, name), "utf8")),
      ["after", "after", "after", "after", "before", "before"]);
  } finally {
    fsp.rename = originalRename;
  }
});

test("a read-only worker overlaps a parent read and results keep model order", async () => {
  const filename = path.join(workspace, "overlap-parent-read.txt");
  fs.writeFileSync(filename, "Parent fixture");
  const originalRead = fsp.readFile;
  let notifyRead!: () => void;
  const readStarted = new Promise<void>(resolve => { notifyRead = resolve; });
  let workerSawRead = false;
  let step = 0;
  fsp.readFile = (async (...args: Parameters<typeof fsp.readFile>) => {
    if (String(args[0]).endsWith("overlap-parent-read.txt")) notifyRead();
    return originalRead(...args);
  }) as typeof fsp.readFile;
  globalThis.fetch = (async (_url, init) => {
    if (init?.method === "GET") return Response.json({ context_length: 128000 });
    const request = JSON.parse(String(init?.body));
    if (request.model === "worker-model") {
      await Promise.race([
        readStarted.then(() => { workerSawRead = true; }),
        new Promise<void>(resolve => setTimeout(resolve, 300)),
      ]);
      return text("Worker result.");
    }
    if (step++ === 0) return toolCall("enable-worker", "load_tools", { names: ["delegate_tasks"] });
    if (step === 2) return multipleToolCalls([
      { id: "delegate-read", name: "delegate_tasks", args: { tasks: [{ role: "explore", task: "Summarize a separate module." }] } },
      { id: "parent-read", name: "read_file", args: { filePath: "overlap-parent-read.txt" } },
    ]);
    return text("Both independent results are ready.");
  }) as typeof fetch;

  try {
    const result = await runAgent("Read the parent fixture while a worker checks the other module.", [], {
      cwd: workspace, apiKey: "fixture", model: "parent-model", baseURL: "https://example.test/v1",
      subagents: { models: { explore: "worker-model" } },
    });
    assert.equal(result.text, "Both independent results are ready.");
    assert.ok(workerSawRead, "the parent read began before the worker finished");
    assert.deepEqual(toolResults(result.messages).slice(-2).map(message => message.tool_call_id), ["delegate-read", "parent-read"]);
  } finally {
    fsp.readFile = originalRead;
  }
});

test("two edits to the same file use sequential revisions", async () => {
  const filePath = "parallel-same-file.txt";
  const file = path.join(workspace, filePath);
  fs.writeFileSync(file, "first");
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  scriptModel([
    multipleToolCalls([
      { id: "first-edit", name: "edit_file", args: { filePath, oldString: "first", newString: "second", expectedHash: hash("first") } },
      { id: "second-edit", name: "edit_file", args: { filePath, oldString: "second", newString: "third", expectedHash: hash("second") } },
    ]),
    text("Both edits applied in order."),
  ]);
  const result = await runAgent("Apply two dependent edits.", [], { cwd: workspace, apiKey: "fixture" });
  assert.equal(result.text, "Both edits applied in order.");
  assert.equal(fs.readFileSync(file, "utf8"), "third");
  assert.ok(toolResults(result.messages).every(message => !message.isError));
});

test("a gateway SSE rejection of the parallel hint retries before any model output", async () => {
  const { requests } = scriptModel([
    sse([{ error: { message: "Upstream rejected unsupported parallel_tool_calls" } }]),
    toolCall("fallback-read", "read_file", { filePath: "big.ts" }),
    text("The serial-compatible provider succeeded."),
  ]);
  const result = await runAgent("Read big.ts.", [], { cwd: workspace, apiKey: "fixture", baseURL: "https://example.test/v1" });
  assert.equal(result.text, "The serial-compatible provider succeeded.");
  assert.deepEqual(requests.map(r => (r as any).parallel_tool_calls), [true, undefined, undefined]);
  assert.equal(toolResults(result.messages).length, 1);
});

test("visible read revisions survive a follow-up and ground independent edits without explicit hashes", async () => {
  const files = ["auto-revision-a.txt", "auto-revision-b.txt"];
  files.forEach(file => fs.writeFileSync(path.join(workspace, file), "original"));
  const options = { cwd: workspace, apiKey: "fixture", baseURL: "https://example.test/v1" };
  scriptModel([
    multipleToolCalls(files.map((filePath, index) => ({ id: `snapshot-${index}`, name: "read_file", args: { filePath } }))),
    text("Both revisions observed."),
  ]);
  const first = await runAgent("Read both files.", [], options);
  assert.equal(toolResults(first.messages).length, 2);
  assert.ok(toolResults(first.messages).every(message => message.fileReadSnapshot));
  const { requests } = scriptModel([
    multipleToolCalls([
      { id: "grounded-edit", name: "edit_file", args: { filePath: "./auto-revision-a.txt", oldString: "original", newString: "edited" } },
      { id: "grounded-write", name: "write_file", args: { filePath: "auto-revision-b.txt", content: "written", expectedHash: "" } },
    ]),
    text("Changed both files."),
  ]);

  const resumed = JSON.parse(JSON.stringify(first.messages)) as ChatMessage[];
  const result = await runAgent("Now change both files.", resumed, options);
  assert.equal(result.text, "Changed both files.");
  assert.ok(toolResults(result.messages).slice(-2).every(message => !message.isError));
  assert.equal(fs.readFileSync(path.join(workspace, files[0]), "utf8"), "edited");
  assert.equal(fs.readFileSync(path.join(workspace, files[1]), "utf8"), "written");
  assert.ok(requests[0].messages.every(message => !("fileReadSnapshot" in message)));
});

test("inferred and explicitly supplied revisions both reject stale writes", async () => {
  const filePath = "stale-auto-revision.txt";
  const filename = path.join(workspace, filePath);
  fs.writeFileSync(filename, "original");
  scriptModel([
    toolCall("snapshot", "read_file", { filePath }),
    toolCall("stale-inferred", "write_file", { filePath, content: "attempted overwrite" }),
    toolCall("fresh-snapshot", "read_file", { filePath }),
    toolCall("stale-explicit", "write_file", {
      filePath, content: "attempted explicit overwrite",
      expectedHash: createHash("sha256").update("original").digest("hex"),
    }),
    text("Both stale writes were rejected."),
  ]);
  const result = await runAgent("Try updating the file.", [], {
    cwd: workspace, apiKey: "fixture",
    onToolResult: (_name, _result, id) => {
      if (id === "snapshot") fs.writeFileSync(filename, "external update");
    },
  });
  const results = toolResults(result.messages);
  assert.match(String(results[1].content), /Stale write rejected/);
  assert.match(String(results[3].content), /Stale write rejected/);
  assert.equal(fs.readFileSync(filename, "utf8"), "external update");
});

test("a read in the same model batch does not ground a write the model already proposed", async () => {
  const filePath = "same-batch-read-write.txt";
  const filename = path.join(workspace, filePath);
  fs.writeFileSync(filename, "original");
  scriptModel([
    multipleToolCalls([
      { id: "same-batch-read", name: "read_file", args: { filePath } },
      { id: "blind-write", name: "write_file", args: { filePath, content: "bare overwrite" } },
    ]),
    text("The write was rejected."),
  ]);
  const result = await runAgent("Inspect the fixture first.", [], { cwd: workspace, apiKey: "fixture" });
  assert.match(String(toolResults(result.messages).at(-1)?.content), /requires expectedHash/);
  assert.equal(fs.readFileSync(filename, "utf8"), "original");
});

test("an excerpted read is not used to infer an overwrite revision", async () => {
  const filePath = "excerpted-read.txt";
  const target = path.join(workspace, filePath);
  fs.writeFileSync(target, "original content");
  const options = { cwd: workspace, apiKey: "fixture" };
  scriptModel([toolCall("excerpt-source", "read_file", { filePath }), text("Observed.")]);
  const first = await runAgent("Read the file.", [], options);
  const history = first.messages.map(message => message.name === "read_file"
    ? { ...message, content: "[Archived excerpt. Read the file again for exact content.]" }
    : message);

  scriptModel([toolCall("unsafe-overwrite", "write_file", { filePath, content: "overwritten" }), text("The overwrite was rejected.")]);
  const result = await runAgent("Overwrite the file.", history, options);
  assert.match(String(toolResults(result.messages).at(-1)?.content), /requires expectedHash/);
  assert.equal(fs.readFileSync(target, "utf8"), "original content");
});

test("successful edits send receipts while full diffs stay available to the UI and history_read", async () => {
  const filePath = "edit-receipt.txt";
  const filename = path.join(workspace, filePath);
  const original = "unchanged first line\nreplace this line\nunchanged last line\n";
  fs.writeFileSync(filename, original);
  const revision = createHash("sha256").update(original).digest("hex");
  let step = 0;
  let displayOutput = "";
  globalThis.fetch = (async (_url, init) => {
    if (init?.method === "GET") return Response.json({ context_length: 128000 });
    const payload = JSON.parse(String(init?.body));
    if (++step === 1) {
      return toolCall("receipt-edit", "edit_file", { filePath, oldString: "replace this line", newString: "new line", expectedHash: revision });
    }
    const edit = payload.messages.find((message: any) => message.tool_call_id === "receipt-edit");
    assert.match(edit.content, /Successfully applied edits to edit-receipt\.txt/);
    assert.match(edit.content, /inspect the full diff/);
    assert.doesNotMatch(edit.content, /@@|^\+new line/m);
    if (step === 2) return toolCall("enable-history", "load_tools", { names: ["history_read"] });
    if (step === 3) {
      const resultId = /^\[transcript ([^\]]+)\]/.exec(edit.content)?.[1];
      assert.ok(resultId);
      return toolCall("read-edit-diff", "history_read", { id: resultId });
    }
    const recovered = payload.messages.find((message: any) => message.tool_call_id === "read-edit-diff");
    assert.match(recovered.content, /@@/);
    assert.match(recovered.content, /\+new line/);
    return text("Inspected the exact diff.");
  }) as typeof fetch;

  const result = await runAgent("Edit the fixture and review the diff.", [], {
    cwd: workspace, apiKey: "fixture",
    onToolResult: (name, output) => { if (name === "edit_file") displayOutput = output.output; },
  });
  assert.equal(result.text, "Inspected the exact diff.");
  const edit = toolResults(result.messages).find(message => message.tool_call_id === "receipt-edit");
  assert.equal(edit?.content, displayOutput);
  assert.match(displayOutput, /@@/);
  assert.match(displayOutput, /^\+new line/m);
});
