import test from "node:test";
import assert from "node:assert/strict";
import { runResearch, type ResearchAdapters, type ResearchSearchResult } from "../src/research/runner";

const searchResults: readonly ResearchSearchResult[] = [
  { url: "https://fixture.test/redirect" },
  { url: "https://fixture.test/duplicate" },
  { url: "https://fixture.test/ignored" },
];

const adapters = (overrides: Partial<ResearchAdapters> = {}): ResearchAdapters => ({
  search: async () => searchResults,
  read: async (result) => ({
    requestedUrl: result.url,
    finalUrl: "https://fixture.test/source",
    retrievedAt: "2026-12-07T00:00:00.000Z",
    title: "Fixture source",
    mimeType: "text/plain",
    extractionMethod: "fixture",
    content: "The fixture states the value is 42.",
  }),
  synthesize: async (_question, sources) => ({
    claims: [
      { text: "The value is 42.", citations: [{ sourceId: sources[0].id, quote: "value is 42" }] },
      { text: "The value is 43.", citations: [{ sourceId: sources[0].id, quote: "value is 43" }] },
      { text: "An unknown source confirms it.", citations: [{ sourceId: "src_missing", quote: "value is 42" }] },
    ],
  }),
  ...overrides,
});

test("bounds collection and verifies exact report citations", async () => {
  let reads = 0;
  const provider = adapters({
    read: async (result, maxBytes) => {
      reads++;
      assert.equal(maxBytes, 128_000);
      return {
        requestedUrl: result.url,
        finalUrl: "https://fixture.test/source",
        retrievedAt: "2026-12-07T00:00:00.000Z",
        title: "Fixture source",
        mimeType: "text/plain",
        extractionMethod: "fixture",
        content: "The fixture states the value is 42.",
      };
    },
  });
  const result = await runResearch({ runId: "runner-fixture", question: "What is the value?", adapters: provider, limits: { maxSources: 2 } });

  assert.equal(reads, 2);
  assert.equal(result.evidence.sourceCount, 2);
  assert.equal(result.report.stopReason, "citation_incomplete");
  assert.equal(result.report.sources[0].url, "https://fixture.test/source");
  assert.deepEqual(result.report.claims.map((claim) => claim.citations[0].status), [
    "verified_quote", "invalid_quote", "unknown_source",
  ]);
  assert.equal(result.status, "partial");
  assert.match(result.report.openQuestions[0], /capped at 2/);
});

test("follows an evidence gap once and reports research progress", async () => {
  let drafts = 0;
  const progress: string[] = [];
  const result = await runResearch({
    runId: "follow-up", question: "What changed and why?",
    limits: { maxSources: 4, maxRounds: 3 },
    onProgress: message => progress.push(message),
    adapters: adapters({
      search: async query => [{ url: query === "Official release rationale" ? "https://fixture.test/why" : "https://fixture.test/what" }],
      synthesize: async (_question, sources) => {
        drafts++;
        return {
          claims: sources.map(source => ({ text: source.title, citations: [{ sourceId: source.id, quote: source.content }] })),
          openQuestions: sources.length === 1 ? ["Why was the change made?"] : [],
          nextSearch: sources.length === 1 ? "Official release rationale" : undefined,
        };
      },
    }),
  });
  assert.equal(drafts, 2);
  assert.equal(result.evidence.sourceCount, 2);
  assert.equal(result.status, "complete");
  assert.ok(progress.some(message => message.startsWith("Extending research")));
  assert.equal(progress.at(-1), "Checking citations against captured text");
});

test("returns partial reports with explicit failures when collection fails", async () => {
  const result = await runResearch({
    runId: "runner-failure",
    question: "Unavailable fixture?",
    adapters: adapters({ search: async () => { throw new Error("fixture search unavailable"); } }),
  });

  assert.equal(result.status, "partial");
  assert.equal(result.report.stopReason, "source_unavailable");
  assert.deepEqual(result.failures, [{ stage: "search", message: "fixture search unavailable" }]);
  assert.equal(result.report.claims.length, 0);
  assert.ok(result.report.openQuestions.length > 0);
});

test("records reader failures while still reporting available source evidence", async () => {
  const result = await runResearch({
    runId: "runner-reader-failure",
    question: "Fixture result?",
    adapters: adapters({
      search: async () => searchResults.slice(0, 2),
      read: async (searchResult) => {
        if (searchResult.url.endsWith("duplicate")) throw new Error("fixture read failed");
        return {
          requestedUrl: searchResult.url,
          finalUrl: "https://fixture.test/source",
          retrievedAt: "2026-12-07T00:00:00.000Z",
          title: "Fixture source",
          mimeType: "text/plain",
          extractionMethod: "fixture",
          content: "The fixture states the value is 42.",
        };
      },
    }),
  });
  assert.equal(result.evidence.sourceCount, 1);
  assert.deepEqual(result.failures, [{ stage: "read", message: "fixture read failed" }]);
  assert.equal(result.report.stopReason, "source_unavailable");
  assert.equal(result.status, "partial");
});

test("propagates preexisting cancellation without calling adapters", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const result = await runResearch({
    runId: "runner-cancelled",
    question: "Should not run?",
    signal: controller.signal,
    adapters: adapters({ search: async () => { called = true; return []; } }),
  });
  assert.equal(called, false);
  assert.equal(result.report.stopReason, "cancelled");
  assert.equal(result.status, "partial");
});

test("bounds oversized citation data before report assembly", async () => {
  const result = await runResearch({
    runId: "runner-long-citation",
    question: "Quote?",
    adapters: adapters({
      search: async () => searchResults.slice(0, 1),
      synthesize: async (_question, sources) => ({
        claims: [{ text: "A claim", citations: [{ sourceId: "x".repeat(300), quote: "quote".repeat(500) }] }],
      }),
    }),
  });
  assert.equal(result.status, "partial");
  assert.equal(result.report.claims[0].citations[0].status, "unknown_source");
  assert.ok(result.report.claims[0].citations[0].span.text.length < 64);
});
