import assert from "node:assert/strict";
import test from "node:test";
import { createResearchCommand } from "../src/commands/research";
import type { CommandContext } from "../src/commands/types";
import type { ChatMessage } from "../src/core/types";
import type { Thread } from "../src/core/thread";

test("a research follow-up reuses the previous topic and records its outcome in model history", async () => {
  const history: ChatMessage[] = [];
  let threads: Thread[] = [];
  const question = "Compare SQLite WAL and rollback journals using official docs.";
  const command = createResearchCommand(async () => async (args, options) => {
    assert.deepEqual(args.slice(-5), ["--base-url", "http://localhost:8787/v1", "--", "start", question]);
    assert.equal(args[args.indexOf("--depth") + 1], "deep");
    options?.progress?.("Searching public sources");
    options?.progress?.("Reading https://sqlite.org/wal.html (1/16)");
    options?.write?.(JSON.stringify({
      jobId: "job_example", report: { stopReason: "source_unavailable", claims: [], sources: [], openQuestions: [] },
      failures: [{ stage: "search", message: "Search providers unavailable" }],
    }));
    return 2;
  });
  const ctx: CommandContext = {
    taskText: "do extensive research", baseURL: "http://localhost:8787/v1", currentModel: "fixture",
    recentResearchPrompt: `/research ${question}`, threadsCount: 0,
    setThreads: update => { threads = typeof update === "function" ? update(threads) : update; },
    setHistory: update => { history.splice(0, history.length, ...(typeof update === "function" ? update(history) : update)); },
    setPromptHistory() {}, setCurrentModel() {}, setIsModelSelectorOpen() {},
  };
  assert.equal(await command.execute(ctx.taskText, ctx), true);
  assert.equal(history[0].content, question);
  assert.match(String(history[1].content), /Search providers unavailable/);
  assert.match(threads[0].response, /job_example/);
  assert.deepEqual(threads[0].steps.map(step => [step.name, step.isRunning]), [
    ["research_search", false], ["research_read", false],
  ]);
});
