import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CommandContext } from "../src/commands/types";
import type { Thread } from "../src/core/thread";
import { attackCommand } from "../src/commands/attack";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import {
  saveSecurityState,
  type SecurityState,
} from "../src/core/securityState";
import { SQLiteEvidenceStore, defaultEvidenceDbPath } from "../src/security/evidence/db";
import { deactivateSecuritySession } from "../src/core/securitySession";

const NOW = new Date();

function makeCtx(cwd: string) {
  const threads: Thread[] = [];
  let currentModel = "test";
  const ctx = {
    taskText: "/attack report",
    cwd,
    baseURL: "",
    get currentModel() {
      return currentModel;
    },
    setCurrentModel: (model: string) => {
      currentModel = model;
    },
    setIsModelSelectorOpen: () => {},
    setThreads: (action: Thread[] | ((prev: Thread[]) => Thread[])) => {
      const next = typeof action === "function" ? action(threads) : action;
      threads.splice(0, threads.length, ...next);
    },
    setPromptHistory: () => {},
    threadsCount: 0,
    startTurn: () => {},
    setTaskObjective: () => {},
  } as unknown as CommandContext;
  return { ctx, threads };
}

function fixtureState(engagementId: string): SecurityState {
  return {
    version: 1,
    revision: 1,
    engagementId,
    objective: "Audit example.edu",
    coverage: ["recon:example.edu"],
    nextSteps: ["retest FIND-B"],
    cases: [],
    updatedAt: NOW.toISOString(),
    findings: [
      { id: "FIND-A", title: "SQL injection in search", severity: "high", evidenceRefs: ["evidence/search.txt"], rationale: "lead only", status: "candidate" },
      { id: "FIND-B", title: "SQL injection in search", severity: "high", evidenceRefs: ["evidence/search.txt"], rationale: "reproduced twice with control", status: "confirmed" },
      { id: "FIND-C", title: "Possible IDOR on invoices", severity: "medium", evidenceRefs: [], rationale: "needs second identity", status: "needs-validation" },
    ],
  };
}

test("/attack report uses the new engine: correct counts, dedup, per-status docs, ledger appendix, SARIF+JSON files", async () => {
  deactivateSecuritySession();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-attack-report-"));
  try {
    const engagement = createEngagement({
      target: "example.edu",
      authorizedBy: "ENG-1",
      allowedHosts: ["example.edu"],
      allowPrivateTargets: true,
    }, NOW);
    await saveEngagement(engagement, dir);
    await saveSecurityState(fixtureState(engagement.id), dir, 0);

    // Seed the durable ledger the report should surface.
    const store = new SQLiteEvidenceStore(defaultEvidenceDbPath(dir));
    store.initSync();
    try {
      store.addFact({ engagementId: engagement.id, kind: "observation", subject: "example.edu/login", text: "login form fields mined", source: "native-param-mining" });
      store.upsertCoverage({ engagementId: engagement.id, surface: "example.edu/graphql", riskClass: "authz", status: "gap", provenance: "machine" });
      store.createIntent({ engagementId: engagement.id, asset: "example.edu/graphql", hypothesis: "GraphQL authorization is not checked per-field" });
    } finally {
      store.close();
    }

    const { ctx, threads } = makeCtx(dir);
    assert.equal(await attackCommand.execute("/attack report", ctx), true);
    const response = threads[0].response;

    // Counts come from the new engine over the deduplicated set: FIND-B is
    // the confirmed winner over candidate FIND-A; FIND-C stays unconfirmed.
    assert.match(response, /- confirmed: 1/);
    assert.equal(response.includes("None confirmed."), false);
    assert.equal(response.includes("3 confirmed issues"), false, "old renderer counted every finding as confirmed");
    assert.match(response, /## Durable ledger/);
    assert.match(response, /login form fields mined/);
    assert.match(response, /example\.edu\/graphql \[authz\] gap/);
    assert.match(response, /GraphQL authorization is not checked per-field/);

    const reportPath = /Report written: (.+)/.exec(response)?.[1].trim();
    const sarifPath = /SARIF written: (.+)/.exec(response)?.[1].trim();
    const jsonPath = /JSON written: (.+)/.exec(response)?.[1].trim();
    assert.ok(reportPath && sarifPath && jsonPath);

    const markdown = await fs.readFile(reportPath, "utf8");
    assert.match(markdown, /Security Assessment Report: example\.edu/);
    assert.match(markdown, /- confirmed: 1/);

    const sarif = JSON.parse(await fs.readFile(sarifPath, "utf8")) as {
      runs: Array<{ results: Array<{ locations?: Array<{ physicalLocation?: { artifactLocation?: { uri?: string } } }> }> }>;
    };
    const results = sarif.runs[0].results;
    assert.equal(results.length, 2, "FIND-B (confirmed winner) and FIND-C (candidate); FIND-A collapsed");
    for (const result of results) {
      assert.ok(result.locations?.[0]?.physicalLocation?.artifactLocation?.uri, "every SARIF result has a displayable location");
    }

    const json = JSON.parse(await fs.readFile(jsonPath, "utf8")) as {
      counts: { byStatus: Record<string, number> };
      ledger?: { factCount: number; coverageFrontier: unknown[]; openIntents: unknown[] };
    };
    assert.equal(json.counts.byStatus.confirmed, 1);
    assert.equal(json.ledger?.factCount, 1);
    assert.equal(json.ledger?.coverageFrontier.length, 1);
    assert.equal(json.ledger?.openIntents.length, 1);

    // Per-finding docs: confirmed winner only in vulns/confirmed, candidate in vulns/potential.
    const workspaceDir = path.dirname(reportPath);
    const confirmedDocs = await fs.readdir(path.join(workspaceDir, "vulns", "confirmed")).catch(() => []);
    const potentialDocs = await fs.readdir(path.join(workspaceDir, "vulns", "potential")).catch(() => []);
    assert.equal(confirmedDocs.some(name => name.startsWith("FIND-B-")), true);
    assert.equal(confirmedDocs.some(name => name.startsWith("FIND-A-")), false, "collapsed candidate must not be filed as confirmed");
    assert.equal(potentialDocs.some(name => name.startsWith("FIND-C-")), true);
  } finally {
    deactivateSecuritySession();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
