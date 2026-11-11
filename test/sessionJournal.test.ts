import { test } from "node:test";
import assert from "node:assert/strict";
import { toSessionJournalEntry } from "../src/core/sessionJournal";
import type { MorpheusEvent } from "../src/protocol/types";

const base = { sessionId: "session", seq: 1, ts: 100, threadId: "thread" };

test("journal keeps useful lifecycle metadata without prompt or tool content", () => {
  const turn = toSessionJournalEntry({ ...base, type: "turn.started", index: 0, prompt: "private prompt", model: "provider/model" } as MorpheusEvent)!;
  assert.equal(turn.model, "provider/model");
  assert.ok(!JSON.stringify(turn).includes("private prompt"));
  const step = toSessionJournalEntry({ ...base, type: "step.started", step: 3 } as MorpheusEvent)!;
  assert.equal(step.step, 3);
  const result = toSessionJournalEntry({ ...base, type: "tool.finished", stepId: "step", callId: "call", name: "read_file", output: "private output", isError: true, durationMs: 42, outputBytes: 14 } as MorpheusEvent)!;
  assert.equal(result.tool, "read_file");
  assert.equal(result.durationMs, 42);
  assert.equal(result.outputBytes, 14);
  assert.equal(result.isError, true);
  assert.ok(!JSON.stringify(result).includes("private output"));
  const end = toSessionJournalEntry({ ...base, type: "turn.finished", outcome: "completed", response: "private response", stopReason: "token_budget" } as MorpheusEvent)!;
  assert.equal(end.stopReason, "token_budget");
  assert.ok(!JSON.stringify(end).includes("private response"));
});
