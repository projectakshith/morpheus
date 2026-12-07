import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Operator } from "../src/provider/operator";
import { RunEvidenceStore } from "../src/research/evidenceStore";
import { createResearchSynthesizer } from "../src/research/modelSynthesis";

test("research synthesis sends a capped request without tools and parses provider JSON", async (t) => {
  const draft = JSON.parse(readFileSync(new URL("./fixtures/research-synthesis.json", import.meta.url), "utf8"));
  const store = new RunEvidenceStore("synthesis-fixture");
  store.addCapture({
    requestedUrl: "https://example.test", finalUrl: "https://example.test",
    title: "Fixture", content: "Text from a public source.", mimeType: "text/plain",
    retrievedAt: "2025-01-01", extractionMethod: "fixture",
  });
  t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    assert.equal(request.tools, undefined);
    assert.equal(request.max_tokens, 256);
    assert.match(request.messages[0].content, /untrusted data/);
    const chunk = JSON.stringify({ choices: [{ delta: { content: JSON.stringify(draft) }, finish_reason: "stop" }] });
    return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`);
  });
  const operator = new Operator({ baseURL: "https://model.example.test/v1", model: "fixture", maxRetries: 0 });
  const synthesize = createResearchSynthesizer(operator, { maxTokens: 256 });
  assert.deepEqual(await synthesize("What does the sample show?", store.listSources()), draft);
});
