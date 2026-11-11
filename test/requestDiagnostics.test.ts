import test from "node:test";
import assert from "node:assert/strict";
import { Operator, type RequestDiagnostic } from "../src/provider/operator";

test("model diagnostics correlate the Neo request without saving message content", async (t) => {
  let header: string | null = null;
  const records: RequestDiagnostic[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    header = new Headers(init?.headers).get("x-request-id");
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":4,"completion_tokens":1,"total_tokens":5}}\n\ndata: [DONE]\n\n');
  });
  const operator = new Operator({ model: "test-model", apiKey: "test-key", baseURL: "http://127.0.0.1:8787/v1", onRequestDiagnostic: record => { records.push(record); } });
  for await (const _event of operator.chatStream({ messages: [{ role: "user", content: "private prompt" }] })) { /* consume stream */ }
  assert.equal(records.length, 1);
  assert.equal(records[0].requestId, header);
  assert.equal(records[0].outcome, "completed");
  assert.equal(records[0].httpStatus, 200);
  assert.equal(records[0].retryCount, 0);
  assert.equal(typeof records[0].firstEventMs, "number");
  assert.equal(records[0].usage?.totalTokens, 5);
  assert.ok(!JSON.stringify(records[0]).includes("private prompt"));
});

test("failed requests emit an error outcome without raw errors", async (t) => {
  const records: RequestDiagnostic[] = [];
  t.mock.method(globalThis, "fetch", async () => new Response("private error", { status: 400 }));
  const operator = new Operator({ model: "test-model", apiKey: "test-key", baseURL: "http://127.0.0.1:8787/v1", maxRetries: 0, onRequestDiagnostic: record => { records.push(record); } });
  await assert.rejects(async () => { for await (const _event of operator.chatStream({ messages: [] })) { /* consume */ } });
  assert.equal(records[0].outcome, "error");
  assert.equal(records[0].httpStatus, 400);
  assert.equal(records[0].errorCategory, "http");
  assert.ok(!JSON.stringify(records[0]).includes("private error"));
});

test("retries retain one correlation ID and record their count", async (t) => {
  const headers: Array<string | null> = [];
  const records: RequestDiagnostic[] = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    headers.push(new Headers(init?.headers).get("x-request-id"));
    if (headers.length === 1) return new Response("temporary", { status: 503 });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const operator = new Operator({ model: "test-model", apiKey: "test-key", baseURL: "http://127.0.0.1:8787/v1", maxRetries: 1, retryBaseDelayMs: 0, onRequestDiagnostic: record => { records.push(record); } });
  for await (const _event of operator.chatStream({ messages: [] })) { /* consume */ }
  assert.equal(headers.length, 2);
  assert.equal(headers[0], headers[1]);
  assert.equal(records[0].requestId, headers[0]);
  assert.equal(records[0].retryCount, 1);
});
