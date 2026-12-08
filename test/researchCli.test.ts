import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runResearchCLI } from "../src/research/cli";
import { ResearchJobStore } from "../src/research/jobStore";

test("research CLI saves a cited report that status and export can reopen", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "morpheus-research-cli-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output: string[] = [];
  const url = "https://museum.example/history";
  const quote = "The museum opened in 1985.";
  const options = {
    jobs: new ResearchJobStore(directory),
    write: (value: string) => output.push(value),
    progress: () => {},
  };
  assert.equal(await runResearchCLI(["When did the museum open?"], {
    ...options,
    adapters: {
      async search() { return [{ url }]; },
      async read() {
        return { requestedUrl: url, finalUrl: url, content: quote, retrievedAt: "2025-01-01", mimeType: "text/plain", title: "Museum history", extractionMethod: "fixture" };
      },
      async synthesize(_question, sources) {
        return { claims: [{ text: quote, citations: [{ sourceId: sources[0].id, quote }] }] };
      },
    },
  }), 0);
  const run = JSON.parse(output[0]);
  assert.equal(run.report.sources[0].url, url);
  assert.equal(run.report.claims[0].citations[0].status, "verified_quote");
  await runResearchCLI(["status", run.jobId], options);
  assert.equal(JSON.parse(output[1]).status, "complete");
  await runResearchCLI(["export", run.jobId], options);
  assert.deepEqual(JSON.parse(output[2]).report, run.report);
});
