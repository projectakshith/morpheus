import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunEvidenceStore } from "../src/research/evidenceStore";

const capture = (content = "The documented limit is 42 requests per minute.") => ({
  requestedUrl: "https://research.example/search?q=limits",
  finalUrl: "https://research.example/article",
  retrievedAt: "2026-12-06T10:00:00.000Z",
  title: "API limits",
  mimeType: "text/html",
  extractionMethod: "readable-text-v1",
  content,
});

test("stores bounded source metadata and returns immutable deterministic IDs", () => {
  const store = new RunEvidenceStore("run-1");
  const first = store.addCapture(capture());
  const duplicate = store.addCapture(capture());

  assert.equal(first.id, duplicate.id);
  assert.equal(first.contentHash.length, 64);
  assert.equal(first.finalUrl, "https://research.example/article");
  assert.equal(store.sourceCount, 1);
  assert.equal(store.storedBytes, Buffer.byteLength(first.content));
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(store.listSources()), true);
  assert.notEqual(new RunEvidenceStore("run-2").addCapture(capture()).id, first.id);
});

test("looks up exact spans and rejects modified, unknown, or out-of-range evidence", () => {
  const store = new RunEvidenceStore("run-1");
  const source = store.addCapture(capture());
  const quote = "42 requests per minute";
  const start = source.content.indexOf(quote);
  const span = store.getSpan(source.id, start, start + quote.length);

  assert.equal(span.text, quote);
  assert.equal(store.validateSpan(span), true);
  assert.equal(store.validateSpan({ ...span, text: "43 requests per minute" }), false);
  assert.equal(store.validateSpan({ ...span, sourceId: "unknown" }), false);
  assert.throws(() => store.getSpan(source.id, -1, 1), RangeError);
  assert.throws(() => store.getSpan("unknown", 0, 1), /unknown evidence source/);
});

test("rejects unbounded captures and unsafe source metadata", () => {
  const store = new RunEvidenceStore("run-1", { maxCaptureBytes: 8, maxRunBytes: 10 });
  assert.throws(() => store.addCapture(capture("123456789")), RangeError);
  assert.throws(() => store.addCapture({ ...capture("ok"), finalUrl: "file:///etc/passwd" }), TypeError);
  assert.throws(() => store.addCapture({ ...capture("ok"), requestedUrl: "https://user:pass@research.example/" }), TypeError);
});

test("enforces per-run byte and source count bounds", () => {
  const byteLimited = new RunEvidenceStore("run-1", { maxCaptureBytes: 8, maxRunBytes: 5 });
  assert.throws(() => byteLimited.addCapture(capture("123456")), RangeError);

  const sourceLimited = new RunEvidenceStore("run-1", { maxSources: 1 });
  sourceLimited.addCapture(capture("first"));
  assert.throws(() => sourceLimited.addCapture({ ...capture("second"), finalUrl: "https://research.example/second" }), RangeError);
});

test("persists a versioned snapshot and restores source IDs and span validation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "morpheus-evidence-"));
  try {
    const path = join(directory, "evidence.json");
    const original = new RunEvidenceStore("run-persisted", { maxSources: 4, maxCaptureBytes: 512, maxRunBytes: 1024 });
    const source = original.addCapture(capture());
    const span = original.getSpan(source.id, 4, 18);

    await original.save(path);
    const raw = JSON.parse(await readFile(path, "utf8"));
    assert.equal(raw.schemaVersion, 1);
    assert.equal(raw.runId, "run-persisted");

    const restored = await RunEvidenceStore.load(path);
    assert.deepEqual(restored.getSource(source.id), source);
    assert.equal(restored.validateSpan(span), true);
    assert.equal(restored.storedBytes, original.storedBytes);
    assert.equal(restored.snapshot().limits.maxSources, 4);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects unsupported versions and altered persisted evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "morpheus-evidence-"));
  try {
    const path = join(directory, "evidence.json");
    const store = new RunEvidenceStore("run-persisted");
    store.addCapture(capture());
    const snapshot = store.snapshot();

    await writeFile(path, JSON.stringify({ ...snapshot, schemaVersion: 99 }));
    await assert.rejects(RunEvidenceStore.load(path), /unsupported evidence snapshot schema version/);

    const tampered = JSON.parse(JSON.stringify(snapshot));
    tampered.sources[0].content = "altered evidence";
    await writeFile(path, JSON.stringify(tampered));
    await assert.rejects(RunEvidenceStore.load(path), /integrity check failed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
