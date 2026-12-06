import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChatMessage } from "../src/core/types";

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
