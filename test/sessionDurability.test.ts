import test from "node:test";
import assert from "node:assert/strict";
import { SessionHost, type SessionHostDeps } from "../src/server/sessionHost";
import type { AgentRunResult } from "../src/core/types";

test("session host exposes failed snapshot persistence with the last durable revision", async () => {
  const host = new SessionHost({
    runAgent: async (_prompt, history): Promise<AgentRunResult> => ({
      text: "finished",
      messages: [...history, { role: "assistant", content: "finished" }],
      steps: 0,
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      stopReason: "completed",
    }),
    persist: async () => { throw new Error("disk full"); },
    baseURL: "",
    isLocal: true,
  } satisfies SessionHostDeps, { cwd: process.cwd(), model: "test" });

  host.startTurn("persist this");
  for (let i = 0; i < 200 && host.snapshot().durability?.status !== "unsaved"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(host.snapshot().threads.at(-1)?.status, "completed");
  assert.equal(host.snapshot().durability?.status, "unsaved");
  assert.equal(host.snapshot().durability?.durableRevision, 0);
  assert.match(host.snapshot().durability?.error ?? "", /disk full/);

  await host.shutdown();
});
