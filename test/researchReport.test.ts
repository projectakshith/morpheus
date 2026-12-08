import test from "node:test";
import assert from "node:assert/strict";
import { RunEvidenceStore } from "../src/research/evidenceStore";
import { buildResearchReport } from "../src/research/report";

test("research report cites final URLs and rejects altered or unknown evidence", () => {
  const store = new RunEvidenceStore("report-fixture");
  const source = store.addCapture({
    requestedUrl: "https://example.test/redirect",
    finalUrl: "https://example.test/source",
    retrievedAt: "2025-01-01T00:00:00.000Z",
    title: "Survey",
    mimeType: "text/plain",
    extractionMethod: "fixture",
    content: "Ten respondents.",
  });
  const span = store.getSpan(source.id, 0, source.content.length);
  const report = buildResearchReport(store, {
    question: "How many respondents?",
    stopReason: "finished",
    claims: [
      { text: "Ten replied", citations: [span] },
      { text: "Twenty replied", citations: [{ ...span, text: "Twenty respondents." }] },
      { text: "Another survey disagreed", citations: [{ ...span, sourceId: "unknown" }] },
    ],
    openQuestions: ["Was the sample representative?"],
  });
  assert.equal(report.citationsComplete, false);
  assert.equal(report.sources[0].url, source.finalUrl);
  assert.deepEqual(report.claims.map(claim => claim.citations[0].status), [
    "verified_quote", "invalid_quote", "unknown_source",
  ]);
  assert.equal(report.claims[0].semanticSupport, "unassessed");
});
