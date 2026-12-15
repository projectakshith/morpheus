import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import {
  createSecurityReportTool,
  saveSecurityState,
  type SecurityState,
} from "../src/core/securityState";
import {
  buildSecurityReport,
  dedupeFindings,
  normalizeSeverity,
} from "../src/security/report";

const NOW = new Date("2026-06-01T00:00:00.000Z");

function fixtureState(): SecurityState {
  return {
    version: 1,
    revision: 3,
    engagementId: "eng-report-1",
    objective: "Audit the example.edu web app",
    coverage: ["recon:example.edu", "api:example.edu/graphql"],
    nextSteps: ["retest FIND-2 after fix"],
    cases: [],
    updatedAt: NOW.toISOString(),
    findings: [
      {
        id: "FIND-1",
        title: "SQL injection in search",
        severity: "High",
        evidenceRefs: ["evidence/search-sqli.txt"],
        rationale: "Boolean differential reproduced twice.",
        status: "confirmed",
      },
      {
        id: "FIND-2",
        title: "Stored XSS in comments",
        severity: "critical",
        evidenceRefs: ["evidence/xss.png"],
        rationale: "Script executed in victim browser context.",
        status: "confirmed",
      },
      {
        id: "FIND-3",
        title: "SQL injection in search",
        severity: "high",
        evidenceRefs: ["evidence/search-sqli.txt"],
        rationale: "Same lead recorded twice.",
        status: "candidate",
      },
      {
        id: "FIND-4",
        title: "Possible IDOR on invoices",
        severity: "medium",
        evidenceRefs: [],
        rationale: "Needs a second identity to test.",
        status: "needs-validation",
      },
      {
        id: "FIND-5",
        title: "Banner version disclosure",
        severity: "informational",
        evidenceRefs: ["evidence/banner.txt"],
        rationale: "Server header only.",
        status: "rejected",
      },
    ],
  };
}

test("normalizeSeverity canonicalizes aliases and casing, unknown falls back", () => {
  assert.equal(normalizeSeverity("High"), "high");
  assert.equal(normalizeSeverity("informational"), "info");
  assert.equal(normalizeSeverity("moderate"), "medium");
  assert.equal(normalizeSeverity("whatever"), "unknown");
  assert.equal(normalizeSeverity(undefined), "unknown");
});

test("dedupeFindings collapses same title+severity+evidence, keeps the first", () => {
  const { unique, duplicates } = dedupeFindings(fixtureState().findings);
  assert.equal(unique.length, 4);
  assert.deepEqual(duplicates.map(f => f.id), ["FIND-3"]);
});

test("markdown separates confirmed results from unconfirmed candidates and rejected items", () => {
  const report = buildSecurityReport(fixtureState(), NOW);
  assert.match(report.markdown, /# Security Report — engagement `eng-report-1`/);
  const confirmedAt = report.markdown.indexOf("## Confirmed findings");
  const candidatesAt = report.markdown.indexOf("## Candidates and needs-validation");
  const xssAt = report.markdown.indexOf("Stored XSS in comments");
  const sqliAt = report.markdown.indexOf("SQL injection in search");
  assert.ok(confirmedAt >= 0 && candidatesAt > confirmedAt);
  assert.ok(xssAt > confirmedAt && xssAt < candidatesAt, "critical confirmed finding is in the confirmed section");
  assert.ok(xssAt < sqliAt, "confirmed findings are ordered by severity (critical before high)");
  const idorAt = report.markdown.indexOf("Possible IDOR on invoices");
  assert.ok(idorAt > candidatesAt, "needs-validation finding is not presented as confirmed");
  assert.match(report.markdown, /## Duplicates collapsed/);
  assert.match(report.markdown, /- recon:example\.edu/);
});

test("sarif is valid 2.1.0 with fingerprinted results and no rejected findings", () => {
  const report = buildSecurityReport(fixtureState(), NOW);
  const sarif = JSON.parse(report.sarif) as {
    version: string;
    runs: Array<{
      tool: { driver: { name: string; rules: Array<{ id: string }> } };
      results: Array<{ ruleId: string; level: string; message: { text: string }; partialFingerprints: Record<string, string> }>;
    }>;
  };
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].tool.driver.name, "morpheus");
  const ids = sarif.runs[0].results.map(r => r.partialFingerprints.morpheusFindingId);
  assert.deepEqual([...ids].sort(), ["FIND-1", "FIND-2", "FIND-4"]);
  const xss = sarif.runs[0].results.find(r => r.partialFingerprints.morpheusFindingId === "FIND-2");
  assert.equal(xss?.level, "error");
  assert.equal(xss?.partialFingerprints.morpheusDedupKey.length, 64);
});

test("json carries dedup keys, counts, and collapsed duplicates", () => {
  const report = buildSecurityReport(fixtureState(), NOW);
  const json = JSON.parse(report.json) as {
    engagementId: string;
    counts: { byStatus: Record<string, number>; duplicatesCollapsed: number };
    findings: Array<{ id: string; severity: string; dedupKey: string }>;
    duplicatesCollapsed: Array<{ id: string }>;
  };
  assert.equal(json.engagementId, "eng-report-1");
  assert.equal(json.counts.duplicatesCollapsed, 1);
  assert.deepEqual(json.duplicatesCollapsed.map(d => d.id), ["FIND-3"]);
  assert.equal(json.findings.find(f => f.id === "FIND-2")?.severity, "critical");
  assert.equal(json.counts.byStatus.confirmed, 2);
});

test("security_report tool renders from the ledger and writes inside the workspace only", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-report-"));
  try {
    const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
    await saveEngagement(engagement, dir);
    const state = { ...fixtureState(), engagementId: engagement.id, revision: 1 };
    await saveSecurityState(state, dir, 0);
    const tool = createSecurityReportTool();

    const rendered = await tool.execute({ format: "markdown" }, dir) as { output: string; metadata: { format: string; sha256: string } };
    assert.match(rendered.output, /## Confirmed findings/);
    assert.equal(rendered.metadata.format, "markdown");
    assert.equal(rendered.metadata.sha256, createHash("sha256").update(rendered.output).digest("hex"));

    const written = await tool.execute({ format: "sarif", outputPath: "reports/findings.sarif" }, dir) as { output: string };
    assert.match(written.output, /reports\/findings\.sarif/);
    const onDisk = await fs.readFile(path.join(dir, "reports/findings.sarif"), "utf8");
    assert.equal(JSON.parse(onDisk).version, "2.1.0");

    const escaped = await tool.execute({ format: "markdown", outputPath: "../escape.md" }, dir) as string;
    assert.match(escaped, /Error: outputPath must be inside the workspace/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("security_report tool errors cleanly without an engagement", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-report-none-"));
  try {
    const tool = createSecurityReportTool();
    const out = await tool.execute({ format: "markdown" }, dir) as string;
    assert.match(out, /Error: no engagement scope found/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("regression: a later confirmed record is never hidden behind an earlier candidate duplicate", () => {
  const state = fixtureState();
  state.findings = [
    { id: "FIND-A", title: "SQL injection in search", severity: "high", evidenceRefs: ["evidence/search-sqli.txt"], rationale: "lead only", status: "candidate" },
    { id: "FIND-B", title: "SQL injection in search", severity: "high", evidenceRefs: ["evidence/search-sqli.txt"], rationale: "reproduced twice", status: "confirmed" },
  ];
  const { unique, duplicates } = dedupeFindings(state.findings);
  assert.deepEqual(unique.map(f => f.id), ["FIND-B"]);
  assert.deepEqual(duplicates.map(f => f.id), ["FIND-A"]);

  const report = buildSecurityReport(state, NOW);
  assert.match(report.markdown, /- confirmed: 1/);
  assert.equal(report.markdown.includes("None confirmed."), false);
  const confirmedAt = report.markdown.indexOf("## Confirmed findings");
  const candidatesAt = report.markdown.indexOf("## Candidates and needs-validation");
  const titleAt = report.markdown.indexOf("SQL injection in search");
  assert.ok(titleAt > confirmedAt && titleAt < candidatesAt, "confirmed winner renders inside the confirmed section");
});

test("regression: an earlier confirmed record is not resurrected over by a later candidate duplicate", () => {
  const findings = [
    { id: "FIND-A", title: "Stored XSS", severity: "critical", evidenceRefs: ["e.png"], rationale: "executed", status: "confirmed" as const },
    { id: "FIND-B", title: "Stored XSS", severity: "critical", evidenceRefs: ["e.png"], rationale: "lead again", status: "candidate" as const },
    { id: "FIND-C", title: "Stored XSS", severity: "critical", evidenceRefs: ["e.png"], rationale: "was a false lead", status: "rejected" as const },
  ];
  const { unique } = dedupeFindings(findings);
  assert.deepEqual(unique.map(f => f.id), ["FIND-A"]);
});

test("summary counts describe the deduplicated set, not raw recorded findings", () => {
  const state = fixtureState();
  // FIND-3 (candidate) duplicates FIND-1 (confirmed): raw counts would say
  // candidate:1 + confirmed:2 across 5 records; rendered counts must be
  // over the 4 unique records.
  const report = buildSecurityReport(state, NOW);
  assert.match(report.markdown, /- confirmed: 2/);
  assert.equal(/- candidate: 1/.test(report.markdown), false, "collapsed candidate duplicate must not be counted");
  assert.match(report.markdown, /Total findings recorded: 5 \(1 duplicate\(s\) collapsed\)/);
});

test("sarifLocationFor derives repo-relative URIs and lines from evidence refs", async () => {
  const { sarifLocationFor } = await import("../src/security/report");
  const base = { severity: "high", rationale: "", status: "confirmed" as const };
  assert.deepEqual(
    sarifLocationFor({ ...base, id: "FIND-U", title: "t", evidenceRefs: ["https://example.edu/api/invoices/1"] }),
    { uri: "api/invoices/1", startLine: 1 },
  );
  assert.deepEqual(
    sarifLocationFor({ ...base, id: "FIND-F", title: "t", evidenceRefs: ["evidence/auth.txt:42"] }),
    { uri: "evidence/auth.txt", startLine: 42 },
  );
  assert.deepEqual(
    sarifLocationFor({ ...base, id: "FIND-A", title: "t", evidenceRefs: ["/Users/op/proj/.morpheus/evidence/a.json"] }),
    { uri: ".morpheus/evidence/a.json", startLine: 1 },
  );
  assert.deepEqual(
    sarifLocationFor({ ...base, id: "FIND-N", title: "t", evidenceRefs: [] }),
    { uri: "morpheus-findings/FIND-N.md", startLine: 1 },
  );
});

test("every SARIF result carries a displayable location and every rule carries help text", () => {
  const report = buildSecurityReport(fixtureState(), NOW);
  const sarif = JSON.parse(report.sarif) as {
    runs: Array<{
      artifacts?: Array<{ location: { uri: string } }>;
      tool: { driver: { rules: Array<{ help?: { text?: string } }> } };
      results: Array<{ locations?: Array<{ physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number } } }> }>;
    }>;
  };
  const run = sarif.runs[0];
  assert.ok(run.results.length > 0);
  for (const result of run.results) {
    assert.equal(result.locations?.length, 1, "GitHub requires at least one location to display a result");
    const physical = result.locations![0].physicalLocation;
    assert.equal(typeof physical?.artifactLocation?.uri, "string");
    assert.ok((physical!.artifactLocation!.uri as string).length > 0);
    assert.ok((physical!.region!.startLine as number) >= 1);
  }
  for (const rule of run.tool.driver.rules) {
    assert.ok(rule.help?.text && rule.help.text.length > 0, "reportingDescriptor help.text is required by GitHub");
  }
  const artifactUris = new Set((run.artifacts ?? []).map(a => a.location.uri));
  for (const result of run.results) {
    assert.equal(artifactUris.has(result.locations![0].physicalLocation!.artifactLocation!.uri as string), true);
  }
  // Fixture FIND-4 has no evidence refs: it must still get the synthetic location.
  const reportIds = run.results.map(r => r.locations![0].physicalLocation!.artifactLocation!.uri);
  assert.ok(reportIds.some(uri => uri === "morpheus-findings/FIND-4.md"));
});

test("ledger secrets recorded before write-time redaction still never reach Markdown or JSON exports", () => {
  const state = fixtureState();
  const dirtyLedger = {
    facts: [{
      id: 1,
      engagementId: state.engagementId,
      kind: "authz_cross_access",
      subject: "https://user:fakeurlpass@example.edu/api/invoices/1",
      text: 'authz_cross_access {"password":"fake-password-12345","note":"api_key=zzz-fake-secret"}',
      source: "native-session-matrix",
      timestamp: Date.now(),
    }],
    coverage: [],
    intents: [],
  };
  const report = buildSecurityReport(state, NOW, { ledger: dirtyLedger as never });
  for (const [format, rendered] of [["markdown", report.markdown], ["json", report.json]] as const) {
    assert.equal(rendered.includes("fake-password-12345"), false, `${format} must not contain the fake password`);
    assert.equal(rendered.includes("zzz-fake-secret"), false, `${format} must not contain the fake api key`);
    assert.equal(rendered.includes("fakeurlpass"), false, `${format} must not contain URL credentials`);
    assert.match(rendered, /<redacted>/, `${format} shows the redaction marker`);
  }
});
