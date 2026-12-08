import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ResearchJobStore } from "../src/research/jobStore";

const digest = (value: string) => import("node:crypto").then(({ createHash }) => createHash("sha256").update(value).digest("hex"));

test("research job checkpoint resumes with replayable settled public reads", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-research-job-"));
  try {
    const store = new ResearchJobStore(directory);
    const created = await store.create({ id: "fixture-job", goal: "Compare public documentation", workspaceId: "fixture" });
    assert.equal(created.capabilityProfile, "public-read");

    const lease = await store.acquireResume(created.id);
    await lease.checkpoint({ status: "running", usage: { inputTokens: 12, outputTokens: 4 } });
    await lease.beginOperation({ id: "read-1", kind: "read", replayPolicy: "read-only", inputHash: await digest("https://example.test/docs") });
    assert.equal(lease.replayResult("read-1"), undefined, "an intent without a committed result must not replay");
    await lease.completeOperation("read-1", { url: "https://example.test/docs", text: "captured fixture" });
    await lease.release();

    const resumed = await store.acquireResume(created.id);
    assert.deepEqual(resumed.replayResult("read-1"), { url: "https://example.test/docs", text: "captured fixture" });
    assert.equal(resumed.job.operationCursor, 1);
    assert.equal(resumed.job.usage.inputTokens, 12);
    await resumed.release();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("research job resume is exclusive and never replays non-read operations", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-research-lock-"));
  try {
    const store = new ResearchJobStore(directory);
    const job = await store.create({ id: "exclusive", goal: "Review a public report", workspaceId: "fixture" });
    const first = await store.acquireResume(job.id);
    await assert.rejects(store.acquireResume(job.id), /already being resumed/);
    await first.beginOperation({ id: "synthesis-1", kind: "synthesize", replayPolicy: "never", inputHash: await digest("sources-v1") });
    await first.completeOperation("synthesis-1", { claims: ["draft"] });
    assert.equal(first.replayResult("synthesis-1"), undefined);
    await first.release();

    const next = await store.acquireResume(job.id);
    await assert.rejects(next.beginOperation({ id: "synthesis-1", kind: "synthesize", replayPolicy: "never", inputHash: await digest("different") }), /different inputs/);
    await next.release();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
