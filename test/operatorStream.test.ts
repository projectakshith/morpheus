import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Operator, type RequestDiagnostic } from "../src/provider/operator";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function sse(events: unknown[], done = false): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + (done ? "data: [DONE]\n\n" : "");
  return new Response(body, { status: 200 });
}

function operatorFor(response: Response): Operator {
  globalThis.fetch = (async () => response) as typeof fetch;
  return new Operator({ baseURL: "https://provider.test/v1", apiKey: "test", maxRetries: 0 });
}

async function collect(response: Response) {
  const events = [];
  for await (const event of operatorFor(response).chatStream({ messages: [{ role: "user", content: "run" }] })) events.push(event);
  return events;
}

const callFragment = (args: string) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "run", arguments: args } }] } }],
});

test("tool proposals are discarded and bare EOF is reported as interrupted", async () => {
  const operator = operatorFor(sse([callFragment('{"command":"echo hi"}') ]));
  let calls = 0;
  await assert.rejects(async () => {
    for await (const event of operator.chatStream({ messages: [{ role: "user", content: "run" }] })) {
      if (event.type === "tool_call") calls++;
    }
  }, /before a terminal finish reason/);
  assert.equal(calls, 0);
});

test("explicit tool finish commits split arguments after a clean EOF", async () => {
  const events = await collect(sse([
    callFragment('{"command":'),
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"echo hi"}' } }] }, finish_reason: "tool_calls" }] },
  ]));
  const calls = events.filter((event) => event.type === "tool_call");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolCall?.function.arguments, '{"command":"echo hi"}');
  assert.equal(events.at(-1)?.type, "finish");
});

test("length finish never commits a syntactically complete proposal", async () => {
  const events = await collect(sse([
    callFragment('{"command":"echo hi"}'),
    { choices: [{ delta: {}, finish_reason: "length" }] },
  ], true));
  assert.equal(events.some((event) => event.type === "tool_call"), false);
  assert.equal(events.at(-1)?.finishReason, "length");
});

test("transport failure after partial prose and a proposal does not emit a call", async () => {
  const encoder = new TextEncoder();
  let disconnect!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial", tool_calls: [{ index: 0, id: "call-1", function: { name: "run", arguments: "{}" } }] } }] })}\n\n`));
      disconnect = () => controller.error(new Error("socket dropped"));
    },
  });
  const operator = operatorFor(new Response(body, { status: 200 }));
  let text = "";
  let calls = 0;
  await assert.rejects(async () => {
    for await (const event of operator.chatStream({ messages: [{ role: "user", content: "run" }] })) {
      if (event.type === "text") {
        text += event.text;
        disconnect();
      }
      if (event.type === "tool_call") calls++;
    }
  }, /socket dropped/);
  assert.equal(text, "partial");
  assert.equal(calls, 0);
});

test("DONE alone cannot commit a pending proposal", async () => {
  await assert.rejects(collect(sse([callFragment("{}")], true)), /before a terminal finish reason/);
});

test("duplicate provider call IDs reject the whole batch", async () => {
  const first = callFragment("{}").choices[0].delta.tool_calls[0];
  await assert.rejects(collect(sse([
    { choices: [{ delta: { tool_calls: [first, { ...first, index: 1 }] }, finish_reason: "tool_calls" }] },
  ], true)), /Duplicate tool call ID/);
});

test("Neo route metadata and provider cache hits are recorded per request", async () => {
  let diagnostic: RequestDiagnostic | undefined;
  const reply = sse([
    { x_neo_route: "example/served-model", choices: [{ delta: {} }] },
    { choices: [{ delta: { content: "Done" }, finish_reason: "stop" }] },
    { usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13, prompt_cache_hit_tokens: 8 } },
  ], true);
  reply.headers.set("x-request-id", "gateway-id");
  let capturedBody: string | undefined;
  globalThis.fetch = (async (_url, init) => {
    capturedBody = String(init?.body);
    return reply;
  }) as typeof fetch;
  const operator = new Operator({
    baseURL: "https://gateway.test/v1",
    model: "auto/model",
    onRequestDiagnostic: record => { diagnostic = record; },
  });

  for await (const _event of operator.chatStream({ system: "Test instructions.", messages: [{ role: "user", content: "hi" }] })) {
    // Consume the stream so its diagnostics are finalized.
  }
  assert.equal(diagnostic?.model, "auto/model");
  assert.equal(diagnostic?.servedRoute, "example/served-model");
  assert.equal(diagnostic?.gatewayRequestId, "gateway-id");
  assert.equal(diagnostic?.usage?.cachedInputTokens, 8);
  assert.ok(capturedBody);
  assert.equal(diagnostic?.bodyBytes, Buffer.byteLength(capturedBody));
  assert.equal(diagnostic?.systemBytes, Buffer.byteLength("Test instructions."));
  assert.equal(diagnostic?.toolSchemaBytes, 0);
});
