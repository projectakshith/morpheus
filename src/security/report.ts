import { createHash } from "node:crypto";
import type { SecurityFinding, SecurityState } from "../core/securityState";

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

function buildSarif(state: SecurityState, unique: readonly SecurityFinding[]): string {
  const ruleIds = [...new Set(unique.map(f => `morpheus/${f.status}`))].sort();
  const sarif = {
    $schema: "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "morpheus",
            rules: ruleIds.map(id => ({ id, name: id, shortDescription: { text: `Morpheus finding (${id.replace("morpheus/", "")})` } })),
          },
        },
        results: unique
          .filter(f => f.status !== "rejected")
          .map(finding => ({
            ruleId: `morpheus/${finding.status}`,
            level: sarifLevel(finding),
            message: { text: finding.rationale ? `${finding.title} — ${finding.rationale}` : finding.title },
            partialFingerprints: {
              morpheusFindingId: finding.id,
              morpheusDedupKey: findingDedupKey(finding),
            },
          })),
        properties: {
          engagementId: state.engagementId,
          totalFindingsRecorded: state.findings.length,
        },
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}

function buildJson(state: SecurityState, unique: readonly SecurityFinding[], duplicates: readonly SecurityFinding[], generatedAt: Date): string {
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
    counts: {
      byStatus: Object.fromEntries([...countBy(unique, f => f.status).entries()].sort()),
      bySeverity: Object.fromEntries([...countBy(unique, f => normalizeSeverity(f.severity)).entries()].sort()),
      duplicatesCollapsed: duplicates.length,
    },
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Builds all three report formats from one ledger snapshot. */
export function buildSecurityReport(state: SecurityState, generatedAt: Date = new Date()): SecurityReport {
  const { unique, duplicates } = dedupeFindings(state.findings);
  const sorted = [...unique].sort(bySeverityThenTitle);
  const sections = {
    unique,
    confirmed: sorted.filter(f => CONFIRMED_STATUSES.has(f.status)),
    candidates: sorted.filter(f => f.status === "candidate" || f.status === "needs-validation"),
    rejected: sorted.filter(f => f.status === "rejected" || f.status === "inconclusive"),
    duplicates,
  };
  return {
    markdown: buildMarkdown(state, sections, generatedAt),
    sarif: buildSarif(state, sorted),
    json: buildJson(state, sorted, duplicates, generatedAt),
  };
}
