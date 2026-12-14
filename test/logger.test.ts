import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { SessionLogger } from "../src/core/logger";
import type { RequestDiagnostic } from "../src/provider/operator";
import { isToolError } from "../src/utils/errors";

test("isToolError safeguards against false positives", async (t) => {
  await t.test("does not flag normal code containing 'error' as failure", () => {
    const normalCode = "export interface Options {\n  errorLinesToPreserve?: number;\n}\nconst isError = false;";
    assert.equal(isToolError(normalCode), false);
  });

  await t.test("does not flag normal code containing 'failed' as failure", () => {
    const codeWithFailed = "function check() {\n  return status === 'failed';\n}";
    assert.equal(isToolError(codeWithFailed), false);
  });

  await t.test("flags outputs starting with Error:", () => {
    assert.equal(isToolError("Error: File not found: src/foo.ts"), true);
  });

  await t.test("flags outputs starting with Command exited with code > 0", () => {
    assert.equal(isToolError("Command exited with code 1\ncat: missing operand"), true);
    assert.equal(isToolError("Command exited with code 127\nnot found"), true);
  });

  await t.test("does not flag Command exited with code 0", () => {
    assert.equal(isToolError("Command exited with code 0\nsuccess"), false);
  });

  await t.test("respects explicit boolean metadata when provided", () => {
    assert.equal(isToolError("any text", true), true);
    assert.equal(isToolError("Error: something", false), false);
  });
});

test("SessionLogger records complete session history", async () => {
  const logger = new SessionLogger();
  await logger.init("test task", "/test/cwd", "test-model");
  await logger.logStep(1);
  await logger.logSteering(1, "focus on tests password=SYNTHETIC_AUDIT_SECRET");
  await logger.logRetry(1, { attempt: 1, delayMs: 2500, error: "429 rate limited" });
  await logger.logReasoning(1, "thinking about src/index.ts with token=SYNTHETIC_AUDIT_SECRET");
  await logger.logAssistantStepText(1, "Let me read src/index.ts first.");
  await logger.logToolCall(1, "read_file", { filePath: "src/index.ts" });
  await logger.logToolCall(1, "http_request", { headers: { Authorization: "Bearer SYNTHETIC_AUDIT_SECRET" } });
  await logger.logToolResult(1, "read_file", "console.log('hello');", false);
  await logger.logToolResult(1, "http_request", "password=SYNTHETIC_AUDIT_SECRET", false);
  await logger.logAssistantResponse("task finished " + "x".repeat(2500));
  await logger.logFinish({ promptTokens: 100, completionTokens: 50, totalTokens: 150 });

  const logPath = logger.getLogPath();
  const latestPath = logger.getLatestPath();

  const sessionContent = await fs.readFile(logPath, "utf-8");
  const latestContent = await fs.readFile(latestPath, "utf-8");

  assert.match(sessionContent, /MORPHEUS SESSION LOG/);
  assert.match(sessionContent, /Task: test task/);
  assert.match(sessionContent, /\[STEERING\] Step 1: focus on tests/);
  assert.match(sessionContent, /\[RETRY\] Step 1: attempt 1, delay 2500ms \| 429 rate limited/);
  assert.match(sessionContent, /\[REASONING\] Step 1:\nthinking about src\/index\.ts/);
  assert.match(sessionContent, /\[ASSISTANT STEP TEXT\] Step 1:\nLet me read src\/index\.ts first\./);
  assert.match(sessionContent, /\[TOOL CALL\] read_file/);
  assert.match(sessionContent, /\[TOOL RESULT\] read_file \(SUCCESS\)/);
  assert.match(sessionContent, /x{2500}/);
  assert.equal(sessionContent.includes("SYNTHETIC_AUDIT_SECRET"), false);
  assert.match(sessionContent, /Token Usage: 100 in \| 50 out \| 150 total/);
  assert.equal(sessionContent, latestContent);
});

test("SessionLogger summarizes request attempts, tool calls, usage and purpose without content", async () => {
  const logger = new SessionLogger();
  await logger.init("ledger task", "/test/cwd", "test-model");
  await logger.logStep(1);
  const request: RequestDiagnostic = {
    requestId: "req-safe-id", model: "test-model", messageCount: 3, toolCount: 1,
    durationMs: 120, outcome: "completed", retryCount: 2,
    usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25, reported: true },
  };
  await logger.logRequest(request, "context_recovery");
  await logger.logToolCall(1, "read_file", { path: "private/path" });
  await logger.logFinish({ promptTokens: 20, completionTokens: 5, totalTokens: 25 });

  const content = await fs.readFile(logger.getLogPath(), "utf-8");
  const ledgerLine = content.split("\n").find(line => line.startsWith("REQUEST LEDGER: "));
  assert.ok(ledgerLine);
  const ledger = JSON.parse(ledgerLine.slice("REQUEST LEDGER: ".length));
  assert.equal(ledger.modelSteps, 1);
  assert.equal(ledger.logicalCalls, 1);
  assert.equal(ledger.transportAttempts, 3);
  assert.equal(ledger.toolCalls, 1);
  assert.equal(ledger.reportedPromptTokens, 20);
  assert.equal(ledger.reportedCompletionTokens, 5);
  assert.equal(ledger.purposes.context_recovery, 1);
  assert.equal(ledger.estimatedUsage, "unavailable");
  assert.equal(ledger.contextOverheadTokens, "unknown");
});
