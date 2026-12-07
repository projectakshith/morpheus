import type { EvidenceSpan, RunEvidenceStore } from "./evidenceStore";

export interface ResearchClaim {
  text: string;
  citations: readonly EvidenceSpan[];
}

export interface ResearchReportInput {
  question: string;
  claims: readonly ResearchClaim[];
  openQuestions: readonly string[];
  stopReason: "finished" | "budget" | "cancelled" | "source_unavailable" | "citation_incomplete" | "coverage_incomplete";
}

/** Verify citations against captured text and derive URLs from the store. */
export function buildResearchReport(store: RunEvidenceStore, input: ResearchReportInput) {
  const sources = new Map<string, { id: string; url: string; title: string; retrievedAt: string }>();
  const claims = input.claims.map(claim => {
    const citations = claim.citations.map(span => {
      const source = store.getSource(span.sourceId);
      if (!source) return { span, status: "unknown_source" as const };
      if (!store.validateSpan(span) || store.getSpan(span.sourceId, span.start, span.end).id !== span.id) {
        return { span, status: "invalid_quote" as const };
      }
      sources.set(source.id, { id: source.id, url: source.finalUrl, title: source.title, retrievedAt: source.retrievedAt });
      return { span, status: "verified_quote" as const };
    });
    return { text: claim.text, citations, semanticSupport: "unassessed" as const };
  });
  const citationsComplete = claims.length > 0 && claims.every(claim =>
    claim.citations.length > 0 && claim.citations.every(citation => citation.status === "verified_quote"),
  );
  return {
    version: 1 as const,
    runId: store.runId,
    question: input.question,
    claims,
    sources: [...sources.values()],
    openQuestions: [...input.openQuestions],
    stopReason: input.stopReason,
    citationsComplete,
  };
}
