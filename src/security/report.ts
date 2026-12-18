import { createHash } from "node:crypto";
import type { SecurityFinding, SecurityState } from "../core/securityState";
import type { CoverageRow, FactRecord, IntentRecord } from "./evidence/db";

/** Snapshot of the durable SQLite ledger, when the caller loaded one. */
export interface LedgerSnapshot {
  facts: FactRecord[];
  coverage: CoverageRow[];
  intents: IntentRecord[];
}

export interface BuildReportOptions {
  ledger?: LedgerSnapshot;
}

/**
 * Deterministic security report builder.
 *
 * Turns the durable test ledger (security-state) into operator- and
 * program-ready artifacts: Markdown for humans, SARIF 2.1.0 for code-scanning
 * pipelines, and JSON for tooling. Findings are deduplicated on
 * (normalized title, severity, sorted evidence refs); duplicates are counted
 * and listed, never silently dropped or double-reported. Only
 * confirmed/retest-passed/remediated findings appear as results; candidates
 * are labelled as such in an appendix so absence of confirmation is never
 * rendered as absence of risk.
 */

export type ReportFormat = "markdown" | "sarif" | "json";

export interface SecurityReport {
  markdown: string;
  sarif: string;
  json: string;
}

const SEVERITY_ORDER: Readonly<Record<string, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
  unknown: 5,
};

export function normalizeSeverity(value: unknown): string {
  const severity = String(value ?? "").trim().toLowerCase();
  if (severity === "informational") return "info";
  if (severity === "moderate") return "medium";
  return severity in SEVERITY_ORDER ? severity : "unknown";
}

function severityRank(finding: SecurityFinding): number {
  return SEVERITY_ORDER[normalizeSeverity(finding.severity)] ?? 5;
}

export function findingDedupKey(finding: SecurityFinding): string {
  const title = finding.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const refs = [...finding.evidenceRefs].sort().join("\n");
  return createHash("sha256").update(`${title}\n${normalizeSeverity(finding.severity)}\n${refs}`).digest("hex");
}

export interface DedupedFindings {
  unique: SecurityFinding[];
  duplicates: SecurityFinding[];
}

/**
 * Lifecycle maturity of a finding record. When the same issue (same dedup
 * key) was recorded multiple times at different lifecycle stages, the most
 * mature record wins — a later `confirmed` must never be hidden behind an
 * earlier `candidate`, and a stale candidate must not resurrect over a
 * confirmed record either. Rejected ranks lowest so an old rejection can
 * never hide a confirmation.
 */
const FINDING_STATUS_RANK: Readonly<Record<string, number>> = {
  candidate: 1,
  inconclusive: 1,
  "needs-validation": 2,
  confirmed: 3,
  "retest-passed": 3,
  remediated: 3,
  rejected: 0,
};

function findingStatusRank(finding: SecurityFinding): number {
  return FINDING_STATUS_RANK[finding.status] ?? 1;
}

/**
 * Collapses records sharing a (title, severity, evidence) key. The winner
 * per key is the highest-lifecycle-status record (ties: the later record).
 * Winners keep their winning occurrence order; losers are duplicates.
 */
export function dedupeFindings(findings: readonly SecurityFinding[]): DedupedFindings {
  const bestByKey = new Map<string, { finding: SecurityFinding; index: number }>();
  findings.forEach((finding, index) => {
    const key = findingDedupKey(finding);
    const current = bestByKey.get(key);
    if (!current) {
      bestByKey.set(key, { finding, index });
      return;
    }
    const challengerRank = findingStatusRank(finding);
    const currentRank = findingStatusRank(current.finding);
    if (challengerRank > currentRank || (challengerRank === currentRank && index > current.index)) {
      bestByKey.set(key, { finding, index });
    }
  });
  const winners = new Set([...bestByKey.values()].map(entry => entry.finding));
  const unique = [...bestByKey.values()].sort((a, b) => a.index - b.index).map(entry => entry.finding);
  const duplicates = findings.filter(finding => !winners.has(finding));
  return { unique, duplicates };
}

const CONFIRMED_STATUSES = new Set(["confirmed", "retest-passed", "remediated"]);

/** True for finding statuses that count as confirmed results in reports. */
export function isConfirmedReportStatus(status: string): boolean {
  return CONFIRMED_STATUSES.has(status);
}

/** Markdown appendix describing the durable ledger state at report time. */
function ledgerSectionMarkdown(ledger: LedgerSnapshot): string {
  const frontier = ledger.coverage.filter(row => row.status === "gap" || row.status === "unexamined");
  const openIntents = ledger.intents.filter(intent => intent.status === "open" || intent.status === "claimed");
  const recentFacts = ledger.facts.slice(-10);
  const bullet = (items: string[], empty: string, cap = 20): string => {
    if (items.length === 0) return empty;
    const shown = items.slice(0, cap);
    const more = items.length > shown.length ? `\n- …and ${items.length - shown.length} more` : "";
    return `${shown.join("\n")}${more}`;
  };
  return [
    "## Durable ledger",
    "",
    `Facts recorded: ${ledger.facts.length}`,
    "",
    bullet(
      recentFacts.map(fact => `- [${fact.kind}] ${fact.subject}: ${fact.text.slice(0, 200)}`),
      "No facts recorded.",
    ),
    "",
    `Coverage frontier (gap/unexamined): ${frontier.length}`,
    "",
    bullet(
      frontier.map(row => `- ${row.surface} [${row.riskClass}] ${row.status} (${row.provenance})`),
      "Frontier empty — every recorded cell is attempted or covered.",
    ),
    "",
    `Open intents: ${openIntents.length}`,
    "",
    bullet(
      openIntents.map(intent => `- #${intent.id} ${intent.asset} — ${intent.hypothesis}`),
      "No open intents.",
    ),
  ].join("\n");
}

function bySeverityThenTitle(a: SecurityFinding, b: SecurityFinding): number {
  return severityRank(a) - severityRank(b) || a.title.localeCompare(b.title);
}

function countBy<T extends string>(items: readonly SecurityFinding[], pick: (f: SecurityFinding) => T): Map<T, number> {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(pick(item), (counts.get(pick(item)) ?? 0) + 1);
  return counts;
}

function findingSection(finding: SecurityFinding): string {
  const lines = [
    `### [${normalizeSeverity(finding.severity).toUpperCase()}] ${finding.title} (\`${finding.id}\`)`,
    "",
    `- Status: ${finding.status}`,
    `- Severity: ${normalizeSeverity(finding.severity)}`,
    finding.evidenceRefs.length
      ? `- Evidence:\n${finding.evidenceRefs.map(ref => `  - \`${ref}\``).join("\n")}`
      : "- Evidence: none recorded",
  ];
  if (finding.rationale) lines.push(`- Rationale: ${finding.rationale}`);
  return lines.join("\n");
}

function buildMarkdown(state: SecurityState, sections: {
  unique: SecurityFinding[];
  confirmed: SecurityFinding[];
  candidates: SecurityFinding[];
  rejected: SecurityFinding[];
  duplicates: SecurityFinding[];
  ledger?: LedgerSnapshot;
}, generatedAt: Date): string {
  // Counts describe the deduplicated set actually rendered below, so the
  // summary can never disagree with the sections (e.g. "confirmed: 1"
  // alongside "None confirmed.").
  const byStatus = countBy(sections.unique, f => f.status);
  const parts: string[] = [
    `# Security Report — engagement \`${state.engagementId}\``,
    "",
    `Generated: ${generatedAt.toISOString()}`,
    "",
    `Objective: ${state.objective || "(not recorded)"}`,
    "",
    "## Summary",
    "",
    ...[...byStatus.entries()].sort().map(([status, count]) => `- ${status}: ${count}`),
    `- Total findings recorded: ${state.findings.length} (${sections.duplicates.length} duplicate(s) collapsed)`,
    "",
    "## Confirmed findings",
    "",
    ...(sections.confirmed.length
      ? [sections.confirmed.map(findingSection).join("\n\n")]
      : ["None confirmed."]),
    "",
    "## Candidates and needs-validation",
    "",
    ...(sections.candidates.length
      ? [sections.candidates.map(findingSection).join("\n\n")]
      : ["None."]),
    "",
    "## Rejected / inconclusive",
    "",
    ...(sections.rejected.length
      ? [sections.rejected.map(f => `- ${f.title} (\`${f.id}\`, ${f.status})`).join("\n")]
      : ["None."]),
    "",
    "## Coverage",
    "",
    ...(state.coverage.length ? [state.coverage.map(item => `- ${item}`).join("\n")] : ["No coverage recorded; unexamined areas are unknown, not clean."]),
    ...(sections.ledger ? ["", ledgerSectionMarkdown(sections.ledger)] : []),
    "",
    "## Next steps",
    "",
    ...(state.nextSteps.length ? [state.nextSteps.map(item => `- ${item}`).join("\n")] : ["None recorded."]),
  ];
  if (sections.duplicates.length) {
    parts.push(
      "",
      "## Duplicates collapsed",
      "",
      ...sections.duplicates.map(f => `- ${f.title} (\`${f.id}\`, ${f.status}) — duplicate record collapsed; the highest-lifecycle record for this title/severity/evidence was kept`),
    );
  }
  return `${parts.join("\n")}\n`;
}

function sarifLevel(finding: SecurityFinding): string {
  if (!CONFIRMED_STATUSES.has(finding.status)) return "warning";
  const severity = normalizeSeverity(finding.severity);
  return severity === "critical" || severity === "high" ? "error" : "warning";
}

/**
 * Derives the SARIF physical location for a finding. GitHub code scanning
 * requires at least one location per result to display the alert, with a
 * repo-relative artifact URI and a 1-based start line. The URI comes from
 * the first evidence reference when usable (URL path for web evidence,
 * the path itself for file evidence, `:line` suffix honoured as the region
 * line); findings without usable evidence get a stable synthetic path
 * under morpheus-findings/ so the result still displays.
 */
export function sarifLocationFor(finding: SecurityFinding): { uri: string; startLine: number } {
  const fallback = { uri: `morpheus-findings/${finding.id}.md`, startLine: 1 };
  const ref = finding.evidenceRefs.find(item => item.trim());
  if (!ref) return fallback;

  let startLine = 1;
  let cleaned = ref.trim();

  // URLs are handled by the URL parser below (their :port is never a line).
  // For file-ish refs, a trailing :NNN is a line number only when the part
  // before it looks like a file path: a known file extension on the basename
  // (review.ts:42 -> review.ts @ 42) or a path separator (evidence/auth:42).
  // A bare host:port (example.edu:8443) has neither and stays untouched.
  const isUrl = /^https?:\/\//i.test(cleaned);
  const lineMatch = /:(\d+)(?::\d+)?$/.exec(cleaned);
  if (lineMatch && !isUrl) {
    const prefix = cleaned.slice(0, lineMatch.index);
    const basename = prefix.split(/[\\/]/).pop() ?? "";
    const knownExtension = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|markdown|txt|html|htm|css|scss|py|rb|go|rs|java|kt|php|sh|bash|zsh|yml|yaml|toml|xml|sql|log|png|jpe?g|gif|svg|pdf|zip|tar|gz)$/i.test(basename);
    const hasPathSeparator = /[/\\]/.test(prefix);
    if (knownExtension || hasPathSeparator) {
      startLine = Math.max(1, Number(lineMatch[1]));
      cleaned = prefix;
    }
  }

  let uri = "";
  if (isUrl) {
    try {
      uri = new URL(cleaned).pathname.replace(/^\/+/, "");
    } catch {
      uri = "";
    }
  } else {
    uri = cleaned.replace(/\\/g, "/");
    uri = uri.split("?")[0].split("#")[0];
    if (uri.startsWith("./")) uri = uri.slice(2);
    if (uri.startsWith("/")) {
      const morpheusIndex = uri.indexOf(".morpheus/");
      uri = morpheusIndex >= 0 ? uri.slice(morpheusIndex) : uri.replace(/^\/+/, "");
    }
  }
  if (!uri || uri === "/") return fallback;
  return { uri, startLine };
}

function sarifPrecision(status: string): string {
  if (CONFIRMED_STATUSES.has(status)) return "high";
  if (status === "needs-validation" || status === "candidate") return "medium";
  return "low";
}

function buildSarif(state: SecurityState, unique: readonly SecurityFinding[], ledger?: LedgerSnapshot): string {
  const reportable = unique.filter(f => f.status !== "rejected");
  const ruleIds = [...new Set(reportable.map(f => `morpheus/${f.status}`))].sort();
  const artifactUris = [...new Set(reportable.map(f => sarifLocationFor(f).uri))].sort();
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "morpheus",
            rules: ruleIds.map(id => {
              const status = id.replace("morpheus/", "");
              return {
                id,
                name: id,
                shortDescription: { text: `Morpheus finding (${status})` },
                fullDescription: { text: `A Morpheus security finding in state "${status}". See the finding rationale and bound evidence in the Morpheus report for reproduction details.` },
                help: { text: `Open the Morpheus report for engagement ${state.engagementId}, find this result by its partialFingerprints.morpheusFindingId, and follow the cited evidence reference to reproduce the issue.` },
                helpUri: "https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning",
                defaultConfiguration: { level: "warning" },
                properties: { tags: ["security"], precision: sarifPrecision(status) },
              };
            }),
          },
        },
        artifacts: artifactUris.map(uri => ({ location: { uri } })),
        results: reportable.map(finding => {
          const location = sarifLocationFor(finding);
          return {
            ruleId: `morpheus/${finding.status}`,
            level: sarifLevel(finding),
            message: { text: finding.rationale ? `${finding.title} — ${finding.rationale}` : finding.title },
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: location.uri },
                  region: { startLine: location.startLine },
                },
              },
            ],
            partialFingerprints: {
              morpheusFindingId: finding.id,
              morpheusDedupKey: findingDedupKey(finding),
            },
          };
        }),
        properties: {
          engagementId: state.engagementId,
          totalFindingsRecorded: state.findings.length,
          ...(ledger ? {
            ledgerFactCount: ledger.facts.length,
            ledgerFrontierCount: ledger.coverage.filter(row => row.status === "gap" || row.status === "unexamined").length,
            ledgerOpenIntents: ledger.intents.filter(intent => intent.status === "open" || intent.status === "claimed").length,
          } : {}),
        },
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}

function buildJson(state: SecurityState, unique: readonly SecurityFinding[], duplicates: readonly SecurityFinding[], generatedAt: Date, ledger?: LedgerSnapshot): string {
  const payload = {
    engagementId: state.engagementId,
    objective: state.objective,
    generatedAt: generatedAt.toISOString(),
    coverage: state.coverage,
    nextSteps: state.nextSteps,
    cases: state.cases,
    findings: unique.map(finding => ({
      ...finding,
      severity: normalizeSeverity(finding.severity),
      dedupKey: findingDedupKey(finding),
    })),
    duplicatesCollapsed: duplicates.map(f => ({ id: f.id, title: f.title, dedupKey: findingDedupKey(f) })),
    ...(ledger ? {
      ledger: {
        factCount: ledger.facts.length,
        facts: ledger.facts.slice(-50).map(fact => ({
          kind: fact.kind,
          subject: fact.subject,
          text: fact.text,
          source: fact.source ?? null,
          evidenceRef: fact.evidenceRef ?? null,
          timestamp: fact.timestamp ?? null,
        })),
        coverageFrontier: ledger.coverage
          .filter(row => row.status === "gap" || row.status === "unexamined")
          .map(row => ({ surface: row.surface, riskClass: row.riskClass, status: row.status, provenance: row.provenance })),
        openIntents: ledger.intents
          .filter(intent => intent.status === "open" || intent.status === "claimed")
          .map(intent => ({ id: intent.id ?? null, asset: intent.asset, hypothesis: intent.hypothesis, status: intent.status })),
      },
    } : {}),
    counts: {
      byStatus: Object.fromEntries([...countBy(unique, f => f.status).entries()].sort()),
      bySeverity: Object.fromEntries([...countBy(unique, f => normalizeSeverity(f.severity)).entries()].sort()),
      duplicatesCollapsed: duplicates.length,
    },
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Builds all three report formats from one ledger snapshot. */
export function buildSecurityReport(state: SecurityState, generatedAt: Date = new Date(), options: BuildReportOptions = {}): SecurityReport {
  const { unique, duplicates } = dedupeFindings(state.findings);
  const sorted = [...unique].sort(bySeverityThenTitle);
  const sections = {
    unique,
    confirmed: sorted.filter(f => CONFIRMED_STATUSES.has(f.status)),
    candidates: sorted.filter(f => f.status === "candidate" || f.status === "needs-validation"),
    rejected: sorted.filter(f => f.status === "rejected" || f.status === "inconclusive"),
    duplicates,
    ledger: options.ledger,
  };
  return {
    markdown: buildMarkdown(state, sections, generatedAt),
    sarif: buildSarif(state, sorted, options.ledger),
    json: buildJson(state, sorted, duplicates, generatedAt, options.ledger),
  };
}
