import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ResearchJobStore } from "../src/research/jobStore";
import { runResearchJob } from "../src/research/runJob";

test("a resumed research run reuses settled reads and checkpoints its validated report", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "morpheus-research-run-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const jobs = new ResearchJobStore(directory);
  const job = await jobs.create({ goal: "When did the museum open?", workspaceId: "fixture" });
  const url = "https://museum.example/about";
  const content = "The museum opened in 1985.";
  let searches = 0;
  let reads = 0;
  const adapters = {
    async search() { searches++; return [{ url }]; },
    async read() {
      reads++;
      return { requestedUrl: url, finalUrl: url, retrievedAt: "2025-01-01T00:00:00Z", title: "Museum history", mimeType: "text/plain", extractionMethod: "fixture", content };
    },
    async synthesize() { return { claims: [] }; },
  };
  const partial = await runResearchJob(jobs, job.id, { adapters });
  assert.equal(partial.status, "partial");
  const reopened = new ResearchJobStore(directory);
  const completed = await runResearchJob(reopened, job.id, {
    adapters: {
      ...adapters,
      async synthesize(_question, sources) {
        return { claims: [{ text: content, citations: [{ sourceId: sources[0].id, quote: content }] }] };
      },
    },
  });
  assert.equal(completed.status, "complete");
  assert.equal(searches, 1);
  assert.equal(reads, 1);
  const saved = await reopened.load(job.id);
  assert.equal(saved.status, "complete");
  assert.deepEqual(saved.operations.at(-1)?.result, completed.report);
});
