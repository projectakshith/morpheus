import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatMessage } from "../src/core/types";
import type { RequestHistoryFallback } from "../src/core/history";

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-fallback-"));
process.env.HOME = sandbox;

test("reduced request history applies only to the route that rejected the archive", async () => {
  const { runAgent } = await import("../src/core/agent");
  const originalFetch = globalThis.fetch;
  const originalOverride = process.env.MORPHEUS_NUM_CTX;
  delete process.env.MORPHEUS_NUM_CTX;
  const requests: Array<{ model: string; messages: ChatMessage[] }> = [];
  const baseURL = "http://127.0.0.1:8787/v1";
  try {
    globalThis.fetch = (async (_input: URL | RequestInfo, init?: RequestInit) => {
      if (init?.method === "GET") return new Response(null, { status: 404 });
      requests.push(JSON.parse(String(init?.body)));
      return new Response('data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }) as typeof fetch;
    const history: ChatMessage[] = [
      { id: "old", role: "user", content: "Keep this original finding in the conversation" },
      { id: "through", role: "assistant", content: "Earlier reply" },
    ];
    const fallback = {
      messages: [{ id: "reduced", role: "assistant" as const, content: "Reduced history" }],
      throughId: "through",
      routeKey: JSON.stringify([baseURL, "small", 128000]),
    };
    for (const model of ["small", "large"]) {
      await runAgent("Continue", history, {
        cwd: sandbox, model, baseURL, maxSteps: 1, disableSubagents: true,
        requestHistoryFallback: fallback,
      });
    }
    assert.equal(requests.length, 2);
    assert.doesNotMatch(JSON.stringify(requests[0].messages), /original finding/);
    assert.match(JSON.stringify(requests[1].messages), /original finding/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOverride === undefined) delete process.env.MORPHEUS_NUM_CTX;
    else process.env.MORPHEUS_NUM_CTX = originalOverride;
  }
});

test("only a history size rejection retries with reduced history", async (t) => {
  const { runAgent } = await import("../src/core/agent");
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) => {
    if (init?.method === "GET") return new Response(null, { status: 404 });
    const body = JSON.parse(String(init?.body));
    requests.push(JSON.stringify(body.messages));
    if (body.model === "invalid") return new Response("Unsupported tool schema", { status: 400 });
    if (requests.at(-1)!.includes("earlier evidence")) {
      return new Response("maximum context length exceeded", { status: 400 });
    }
    return new Response('data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const history: ChatMessage[] = [
    { role: "user", content: "earlier evidence" },
    { role: "assistant", content: "Recorded." },
  ];
  const options = { cwd: sandbox, baseURL: "http://127.0.0.1:8787/v1", maxSteps: 1, disableSubagents: true };
  let fallback: RequestHistoryFallback | undefined;
  const invalid = await runAgent("Continue", history, { ...options, model: "invalid", onRequestHistoryFallback: value => { fallback = value; } });
  assert.equal(requests.length, 1);
  assert.match(invalid.error ?? "", /Unsupported tool schema/);
  assert.equal(fallback, undefined);
  const recovered = await runAgent("Continue", history, { ...options, model: "small", onRequestHistoryFallback: value => { fallback = value; } });
  assert.equal(recovered.error, undefined);
  assert.equal(requests.length, 3);
  assert.match(requests[1], /earlier evidence/);
  assert.doesNotMatch(requests[2], /earlier evidence/);
  assert.ok(fallback);
});
