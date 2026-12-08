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
  readonly nextSearch?: string;
}

/** Provider adapters are injected by the caller; this module performs no I/O beyond them. */
export interface ResearchAdapters {
  search(query: string, maxResults: number, signal?: AbortSignal): Promise<readonly ResearchSearchResult[]>;
  read(result: ResearchSearchResult, maxBytes: number, signal?: AbortSignal): Promise<EvidenceCaptureInput>;
  synthesize(question: string, sources: readonly EvidenceSource[], signal?: AbortSignal): Promise<ResearchSynthesis>;
}

export interface ResearchRunnerLimits {
  maxSources?: number;
  maxRounds?: number;
  maxCaptureBytes?: number;
  maxRunBytes?: number;
}

export interface ResearchRunOptions {
  runId: string;
  question: string;
  adapters: ResearchAdapters;
  limits?: ResearchRunnerLimits;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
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

  const seen = new Set<string>();
  const progress = (message: string) => options.onProgress?.(message);
  async function collect(query: string, count: number, label: string, readLimit: number) {
    if (isCancelled() || readLimit <= 0) return;
    progress(label);
    let results: readonly ResearchSearchResult[];
    try {
      results = await options.adapters.search(query, count, options.signal);
      if (!Array.isArray(results)) throw new TypeError("search adapter must return an array");
      if (results.length > limits.maxSources) openQuestions.push(`Search results were capped at ${limits.maxSources} sources.`);
    } catch (error) {
      if (!isCancelled()) failures.push({ stage: "search", message: safeError(error) });
      return;
    }
    for (const result of results) {
      if (isCancelled() || store.sourceCount >= readLimit || seen.size >= limits.maxSources) break;
      if (!result || typeof result.url !== "string" || seen.has(result.url)) continue;
      seen.add(result.url);
      progress(`Reading ${safeUrl(result)} (${seen.size}/${limits.maxSources})`);
      try {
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
  }

  async function synthesize() {
    if (isCancelled() || store.sourceCount === 0) return undefined;
    progress(`Drafting from ${store.sourceCount} captured sources`);
    try {
      const draft = await options.adapters.synthesize(question, store.listSources(), options.signal);
      if (isCancelled()) return undefined;
      if (!draft || !Array.isArray(draft.claims)) throw new TypeError("synthesis adapter returned invalid claims");
      const questions = (draft.openQuestions ?? []).slice(0, 32).map(item => boundedText(item, "open question", 512));
      const claims = draft.claims.slice(0, 100).map((claim: ResearchClaimDraft) => {
        if (!claim || typeof claim.text !== "string" || !Array.isArray(claim.citations)) {
          throw new TypeError("synthesis adapter returned an invalid claim");
        }
        return {
          text: boundedText(claim.text, "claim", 4_096),
          citations: claim.citations.slice(0, 16).map((citation: ResearchCitationDraft) => citationSpan(store, citation)),
        };
      });
      if (draft.claims.length > 100) questions.push("Claims were capped at 100.");
      const nextSearch = draft.nextSearch === undefined ? undefined : boundedText(draft.nextSearch, "follow-up search", 512);
      return { claims, questions, nextSearch };
    } catch (error) {
      if (!isCancelled()) {
        failures.push({ stage: "synthesis", message: safeError(error) });
        openQuestions.push("Findings could not be synthesized from the captured sources.");
      }
      return undefined;
    }
  }

  const rounds = Math.min(5, Math.max(1, limits.maxRounds ?? 1));
  const searched = new Set<string>();
  let draft: Awaited<ReturnType<typeof synthesize>>;
  let query = question;
  const needsEvidence = () => !draft?.claims.length || Boolean(draft.nextSearch) ||
    draft.claims.some(claim => !claim.citations.length || claim.citations.some(span => !store.validateSpan(span)));
  for (let round = 0; round < rounds && !isCancelled() && seen.size < limits.maxSources; round++) {
    const normalized = query.trim().toLowerCase();
    if (!normalized || searched.has(normalized)) break;
    searched.add(normalized);
    const remaining = limits.maxSources - seen.size;
    const count = Math.min(remaining, Math.ceil(remaining / (rounds - round)));
    const before = store.sourceCount;
    await collect(query, count, round === 0 ? "Searching public sources" : `Extending research (round ${round + 1}/${rounds})`, before + count);
    if (store.sourceCount > before) draft = await synthesize() ?? draft;
    if (!needsEvidence()) break;
    query = draft?.nextSearch ?? (draft?.questions[0]
      ? `${question.slice(0, 3_500)} Missing evidence: ${draft.questions[0]}`
      : `${question.slice(0, 3_500)} ${["primary sources official documentation", "limitations alternatives tradeoffs", "comparative evidence", "source documentation examples"][round % 4]}`);
  }
  const claims = draft?.claims ?? [];
  if (draft?.nextSearch) openQuestions.push(`Unrun follow-up: ${draft.nextSearch}`);
  openQuestions.push(...(draft?.questions ?? []));
  progress("Checking citations against captured text");

  if (isCancelled()) openQuestions.push("Research was cancelled before all steps completed.");
  if (failures.length && openQuestions.length === 0) openQuestions.push("Some research steps did not complete.");
  const report = buildResearchReport(store, {
    question,
    claims,
    openQuestions,
    stopReason: isCancelled() ? "cancelled" : failures.length || store.sourceCount === 0 ? "source_unavailable"
      : claims.length === 0 || claims.some(claim => !claim.citations.length || claim.citations.some(span => !store.validateSpan(span)))
        ? "citation_incomplete" : needsEvidence() || draft?.questions.length ? "coverage_incomplete" : "finished",
  });
  return Object.freeze({
    status: report.citationsComplete && report.stopReason === "finished" ? "complete" : "partial",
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
