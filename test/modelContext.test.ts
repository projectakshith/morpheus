import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveModelContext } from "../src/provider/modelContext";
import { Operator } from "../src/provider/operator";

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-context-"));
process.env.HOME = sandbox;

test("model context follows the selected model through the agent request", async () => {
  const { runAgent } = await import("../src/core/agent");
  const originalFetch = globalThis.fetch;
  const originalOverride = process.env.MORPHEUS_NUM_CTX;
  delete process.env.MORPHEUS_NUM_CTX;
  const requestedModels: string[] = [];
  try {
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "GET") {
        assert.equal(new Headers(init.headers).get("authorization"), "Bearer fixture");
        const model = decodeURIComponent(url.pathname.split("/").at(-1)!);
        requestedModels.push(model);
        return Response.json({ contextLimit: model === "wide" ? "1,000,000 tokens" : "32,768 tokens" });
      }
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, requestedModels.at(-1));
      return new Response('data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }) as typeof fetch;

    for (const [model, contextLimit] of [["small", 32768], ["wide", 1000000]] as const) {
      const result = await runAgent("Reply briefly", [], {
        model,
        apiKey: "fixture",
        baseURL: "http://127.0.0.1:8787/v1",
        maxSteps: 1,
        disableSubagents: true,
      });
      assert.equal(result.usage.contextLimit, contextLimit);
    }
    assert.deepEqual(requestedModels, ["small", "wide"]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalOverride === undefined) delete process.env.MORPHEUS_NUM_CTX;
    else process.env.MORPHEUS_NUM_CTX = originalOverride;
  }
});

test("model context falls back when the catalog omits a numeric limit", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json({ contextLimit: "provider catalog" })) as typeof fetch;
    assert.equal(await resolveModelContext("http://127.0.0.1:8787/v1", "unknown"), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("explicit context override prevents metadata lookup", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = (async () => {
      calls++;
      throw new Error("metadata should not be requested");
    }) as typeof fetch;
    const operator = new Operator({ isLocal: true, numCtx: 16_384 });
    assert.equal(await operator.resolveModelContext(), 16_384);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("model context lookup uses the resolved default endpoint and model", async () => {
  const { runAgent } = await import("../src/core/agent");
  const originalFetch = globalThis.fetch;
  const originalLocalModel = process.env.MORPHEUS_LOCAL_MODEL;
  const originalBaseURL = process.env.MORPHEUS_BASE_URL;
  const originalOverride = process.env.MORPHEUS_NUM_CTX;
  delete process.env.MORPHEUS_LOCAL_MODEL;
  delete process.env.MORPHEUS_BASE_URL;
  delete process.env.MORPHEUS_NUM_CTX;
  try {
    const requests: string[] = [];
    globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
      const url = String(input);
      requests.push(url);
      if (init?.method === "GET") return Response.json({ context_length: 32_768 });
      const body = JSON.parse(String(init?.body));
      assert.equal(body.model, "qwen2.5-coder:7b");
      return new Response('data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }) as typeof fetch;

    const result = await runAgent("Reply briefly", [], {
      isLocal: true,
      maxSteps: 1,
      disableSubagents: true,
    });
    assert.equal(result.usage.contextLimit, 32_768);
    assert.deepEqual(requests, [
      "http://localhost:11434/v1/models/qwen2.5-coder%3A7b",
      "http://localhost:11434/v1/chat/completions",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalLocalModel === undefined) delete process.env.MORPHEUS_LOCAL_MODEL;
    else process.env.MORPHEUS_LOCAL_MODEL = originalLocalModel;
    if (originalBaseURL === undefined) delete process.env.MORPHEUS_BASE_URL;
    else process.env.MORPHEUS_BASE_URL = originalBaseURL;
    if (originalOverride === undefined) delete process.env.MORPHEUS_NUM_CTX;
    else process.env.MORPHEUS_NUM_CTX = originalOverride;
  }
});
