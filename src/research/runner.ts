import { RunEvidenceStore, type EvidenceCaptureInput, type EvidenceSource, type EvidenceSpan, type EvidenceStoreLimits } from "./evidenceStore";
import { buildResearchReport } from "./report";

export interface ResearchSearchResult {
  readonly url: string;
  readonly title?: string;
}

export interface ResearchCitationDraft {
  readonly sourceId: string;
  readonly quote: string;
}

export interface ResearchClaimDraft {
  readonly text: string;
  readonly citations: readonly ResearchCitationDraft[];
}

export interface ResearchSynthesis {
  readonly claims: readonly ResearchClaimDraft[];
  readonly openQuestions?: readonly string[];
}

/** Provider adapters are injected by the caller; this module performs no I/O beyond them. */
export interface ResearchAdapters {
  search(query: string, maxResults: number, signal?: AbortSignal): Promise<readonly ResearchSearchResult[]>;
  read(result: ResearchSearchResult, maxBytes: number, signal?: AbortSignal): Promise<EvidenceCaptureInput>;
  synthesize(question: string, sources: readonly EvidenceSource[], signal?: AbortSignal): Promise<ResearchSynthesis>;
}

export interface ResearchRunnerLimits {
  maxSources?: number;
  maxCaptureBytes?: number;
  maxRunBytes?: number;
}

export interface ResearchRunOptions {
  runId: string;
  question: string;
  adapters: ResearchAdapters;
  limits?: ResearchRunnerLimits;
  signal?: AbortSignal;
}

export interface ResearchRunResult {
  readonly status: "complete" | "partial";
  readonly report: ReturnType<typeof buildResearchReport>;
  readonly failures: readonly { stage: "search" | "read" | "synthesis"; message: string }[];
  readonly evidence: RunEvidenceStore;
}

const DEFAULT_RUNNER_LIMITS = {
  maxSources: 8,
  maxCaptureBytes: 128_000,
  maxRunBytes: 512_000,
} as const;

export async function runResearch(options: ResearchRunOptions): Promise<ResearchRunResult> {
  const question = boundedText(options.question, "question", 4_096);
  const limits = { ...DEFAULT_RUNNER_LIMITS, ...options.limits };
  const store = new RunEvidenceStore(options.runId, limits satisfies EvidenceStoreLimits);
  const failures: Array<{ stage: "search" | "read" | "synthesis"; message: string }> = [];
  const openQuestions: string[] = [];
  const isCancelled = () => options.signal?.aborted === true;

  let results: readonly ResearchSearchResult[] = [];
  try {
    const found = isCancelled() ? [] : await options.adapters.search(question, limits.maxSources, options.signal);
    if (isCancelled()) throw new ResearchCancelled();
    if (!Array.isArray(found)) throw new TypeError("search adapter must return an array");
    results = found.slice(0, limits.maxSources);
    if (found.length > limits.maxSources) openQuestions.push(`Search results were capped at ${limits.maxSources} sources.`);
  } catch (error) {
    if (!isCancelled()) failures.push({ stage: "search", message: safeError(error) });
  }

  for (const result of results) {
    if (isCancelled()) break;
    try {
      if (!result || typeof result.url !== "string") throw new TypeError("search result is missing a URL");
      const capture = await options.adapters.read(result, limits.maxCaptureBytes, options.signal);
      if (isCancelled()) break;
      if (!capture || typeof capture.content !== "string") throw new TypeError("reader returned an invalid capture");
      if (canonicalHttpUrl(capture.requestedUrl) !== canonicalHttpUrl(result.url)) {
        throw new TypeError("reader capture does not match the requested search result URL");
      }
      store.addCapture(capture);
    } catch (error) {
      if (!isCancelled()) {
        failures.push({ stage: "read", message: safeError(error) });
        openQuestions.push(`Could not capture ${safeUrl(result)}.`);
      }
    }
  }

  let claims: Array<{ text: string; citations: EvidenceSpan[] }> = [];
  if (store.sourceCount > 0 && !isCancelled()) {
    try {
      const synthesized = await options.adapters.synthesize(question, store.listSources(), options.signal);
      if (isCancelled()) throw new ResearchCancelled();
      if (!synthesized || !Array.isArray(synthesized.claims)) throw new TypeError("synthesis adapter returned invalid claims");
      if (Array.isArray(synthesized.openQuestions)) openQuestions.push(...synthesized.openQuestions.slice(0, 32).map((item) => boundedText(item, "open question", 512)));
      claims = synthesized.claims.slice(0, 100).map((claim: ResearchClaimDraft) => {
        if (!claim || typeof claim.text !== "string" || !Array.isArray(claim.citations)) {
          throw new TypeError("synthesis adapter returned an invalid claim");
        }
        return {
          text: boundedText(claim.text, "claim", 4_096),
          citations: claim.citations.slice(0, 16).map((citation: ResearchCitationDraft) => citationSpan(store, citation)),
        };
      });
      if (synthesized.claims.length > 100) openQuestions.push("Claims were capped at 100.");
    } catch (error) {
      if (!isCancelled()) {
        failures.push({ stage: "synthesis", message: safeError(error) });
        openQuestions.push("Findings could not be synthesized from the captured sources.");
      }
    }
  }

  if (isCancelled()) openQuestions.push("Research was cancelled before all steps completed.");
  if (failures.length && openQuestions.length === 0) openQuestions.push("Some research steps did not complete.");
  const report = buildResearchReport(store, {
    question,
    claims,
    openQuestions,
    stopReason: isCancelled() ? "cancelled" : failures.length || store.sourceCount === 0 ? "source_unavailable" : "finished",
  });
  return Object.freeze({
    status: report.citationsComplete && failures.length === 0 ? "complete" : "partial",
    report,
    failures: Object.freeze(failures.map((failure) => Object.freeze(failure))),
    evidence: store,
  });
}

function citationSpan(store: RunEvidenceStore, citation: ResearchCitationDraft): EvidenceSpan {
  if (!citation || typeof citation.sourceId !== "string" || typeof citation.quote !== "string" || citation.quote.length === 0) {
    throw new TypeError("citation must include a source ID and non-empty quote");
  }
  const sourceId = citation.sourceId.length <= 256 ? citation.sourceId : "src_invalid_identifier";
  const source = store.getSource(sourceId);
  if (citation.quote.length > 2_048) {
    const text = "citation quote exceeds 2048 characters";
    return Object.freeze({ id: "span_invalid", sourceId, start: 0, end: 1, text });
  }
  if (!source) {
    return Object.freeze({ id: "span_unknown", sourceId, start: 0, end: 1, text: citation.quote });
  }
  const start = source.content.indexOf(citation.quote);
  if (start < 0) {
    const length = Math.min(Math.max(1, citation.quote.length), Math.max(1, source.content.length));
    return Object.freeze({ id: "span_invalid", sourceId: source.id, start: 0, end: length, text: citation.quote });
  }
  return store.getSpan(source.id, start, start + citation.quote.length);
}

class ResearchCancelled extends Error {}

function boundedText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) throw new TypeError(`${name} must be a non-empty string of at most ${maxLength} characters`);
  return value;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "adapter failed";
  return message.slice(0, 300) || "adapter failed";
}

function safeUrl(result: ResearchSearchResult): string {
  try {
    const url = new URL(result.url);
    return `${url.origin}${url.pathname}`.slice(0, 256);
  } catch {
    return "a search result";
  }
}

function canonicalHttpUrl(value: string): string {
  const url = new URL(value);
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new TypeError("search result URL must be public HTTP(S) without credentials");
  }
  return url.href;
}
