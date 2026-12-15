import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SQLiteEvidenceStore } from "../src/security/evidence/db";

async function tempStore(): Promise<{ store: SQLiteEvidenceStore; dbPath: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-"));
  const dbPath = path.join(dir, "evidence.sqlite");
  const store = new SQLiteEvidenceStore(dbPath);
  store.initSync();
  return { store, dbPath };
}

test("facts are append-only, ordered, engagement-scoped, and survive reopen", async () => {
  const { store, dbPath } = await tempStore();
  try {
    const first = store.addFact({ engagementId: "eng-1", kind: "observation", subject: "example.edu", text: "login page found", source: "katana" });
    store.addFact({ engagementId: "eng-1", kind: "observation", subject: "example.edu", text: "shell lost; reconnected via jump host", source: "worker-2" });
    store.addFact({ engagementId: "eng-2", kind: "observation", subject: "other.example", text: "unrelated engagement fact" });
    assert.ok(first > 0);
    const facts = store.listFacts("eng-1");
    assert.deepEqual(facts.map(f => f.text), [
      "login page found",
      "shell lost; reconnected via jump host",
    ]);
    store.close();

    const reopened = new SQLiteEvidenceStore(dbPath);
    reopened.initSync();
    try {
      assert.equal(reopened.listFacts("eng-1").length, 2);
      assert.equal(reopened.listFacts("eng-2").length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    store.close();
    await fs.rm(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("intent lifecycle: open -> claimed -> concluded, then immutable", async () => {
  const { store, dbPath } = await tempStore();
  try {
    const id = store.createIntent({
      engagementId: "eng-1",
      asset: "example.edu",
      method: "GET",
      path: "/api/invoices/1",
      hypothesis: "Invoice objects are not ownership-checked",
    });
    assert.equal(store.getIntent(id)?.status, "open");

    store.claimIntent(id, "worker-bola");
    const claimed = store.getIntent(id);
    assert.equal(claimed?.status, "claimed");
    assert.equal(claimed?.worker, "worker-bola");
    assert.throws(() => store.claimIntent(id, "worker-2"), /only open intents/);

    store.concludeIntent(id, "BOLA confirmed with paired control", ["evidence/invoice-bola.json"]);
    const concluded = store.getIntent(id);
    assert.equal(concluded?.status, "concluded");
    assert.equal(concluded?.conclusion, "BOLA confirmed with paired control");
    assert.deepEqual(concluded?.evidenceRefs, ["evidence/invoice-bola.json"]);
    assert.equal(typeof concluded?.concludedAt, "number");

    assert.throws(() => store.concludeIntent(id, "again"), /immutable/);
    assert.throws(() => store.abandonIntent(id), /immutable/);
    assert.throws(() => store.claimIntent(99999, "worker-x"), /Unknown intent/);

    const second = store.createIntent({ engagementId: "eng-1", asset: "example.edu", hypothesis: "SSRF via webhook URL" });
    store.abandonIntent(second);
    assert.equal(store.getIntent(second)?.status, "abandoned");
    assert.deepEqual(store.listIntents("eng-1", "concluded").map(i => i.id), [id]);
    assert.equal(store.listIntents("eng-1").length, 2);
  } finally {
    store.close();
    await fs.rm(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("coverage ledger upserts cells and the frontier is exactly gap/unexamined", async () => {
  const { store, dbPath } = await tempStore();
  try {
    store.upsertCoverage({ engagementId: "eng-1", surface: "example.edu/graphql", riskClass: "authz", status: "unexamined", provenance: "machine" });
    store.upsertCoverage({ engagementId: "eng-1", surface: "example.edu/login", riskClass: "authn", status: "covered", provenance: "machine", detail: "3 identities tested" });
    store.upsertCoverage({ engagementId: "eng-1", surface: "example.edu/search", riskClass: "injection", status: "gap", provenance: "reported", detail: "blind techniques not yet run" });

    // Same cell again: updates in place, provenance flips to observed.
    store.upsertCoverage({ engagementId: "eng-1", surface: "example.edu/graphql", riskClass: "authz", status: "attempted", provenance: "machine" });
    const all = store.listCoverage("eng-1");
    assert.equal(all.length, 3);
    assert.equal(all.find(r => r.surface.endsWith("graphql"))?.status, "attempted");

    const frontier = store.coverageFrontier("eng-1");
    assert.deepEqual(frontier.map(r => r.surface), ["example.edu/search"]);

    assert.throws(
      () => store.upsertCoverage({ engagementId: "eng-1", surface: "x", riskClass: "y", status: "done" as never, provenance: "machine" }),
      /Unknown coverage status/,
    );
    assert.throws(
      () => store.upsertCoverage({ engagementId: "eng-1", surface: "x", riskClass: "y", status: "gap", provenance: "vibes" as never }),
      /Unknown coverage provenance/,
    );
  } finally {
    store.close();
    await fs.rm(path.dirname(dbPath), { recursive: true, force: true });
  }
});

test("existing evidence rows coexist with the new ledger tables", async () => {
  const { store, dbPath } = await tempStore();
  try {
    store.add({ engagementId: "eng-1", kind: "recon", target: "example.edu", evidenceText: "scan output" });
    store.addFact({ engagementId: "eng-1", kind: "note", subject: "example.edu", text: "ledger works beside evidence" });
    assert.equal(store.countByEngagement("eng-1"), 1);
    assert.equal(store.listFacts("eng-1").length, 1);
    assert.equal(store.getByEngagement("eng-1").length, 1);
  } finally {
    store.close();
    await fs.rm(path.dirname(dbPath), { recursive: true, force: true });
  }
});

import { DatabaseSync } from "node:sqlite";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import { syncCasesToLedger, type SecurityState } from "../src/core/securityState";
import { recordExecutionInLedger } from "../src/tools/providerTools";
import { defaultEvidenceDbPath } from "../src/security/evidence/db";

test("external_ref round-trips and migrates pre-existing databases without the column", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-extref-"));
  const dbPath = path.join(dir, "evidence.sqlite");
  try {
    // Simulate an older database: intents table without external_ref.
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE intents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engagement_id TEXT NOT NULL, asset TEXT NOT NULL, method TEXT, path TEXT,
        hypothesis TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', worker TEXT,
        evidence_refs TEXT NOT NULL DEFAULT '[]', conclusion TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, concluded_at INTEGER
      );
    `);
    legacy.close();

    const store = new SQLiteEvidenceStore(dbPath);
    store.initSync();
    try {
      const id = store.createIntent({
        engagementId: "eng-1",
        asset: "example.edu",
        hypothesis: "case-synced intent",
        externalRef: "case:CASE-9",
      });
      const found = store.findIntentByExternalRef("eng-1", "case:CASE-9");
      assert.equal(found?.id, id);
      assert.equal(found?.externalRef, "case:CASE-9");
      assert.equal(store.findIntentByExternalRef("eng-1", "case:nope"), undefined);
      assert.equal(store.getIntent(id)?.externalRef, "case:CASE-9");
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("syncCasesToLedger mirrors cases to intents idempotently and concludes on confirmation", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-sync-"));
  try {
    const base: SecurityState = {
      version: 1,
      revision: 1,
      engagementId: "eng-sync",
      objective: "",
      coverage: [],
      nextSteps: [],
      findings: [],
      updatedAt: new Date().toISOString(),
      cases: [
        { id: "CASE-1", hypothesis: "Invoice IDOR", asset: "example.edu", method: "GET", path: "/api/invoices/1", identity: "alice", expected: "403 for bob", observed: "", status: "running", evidenceRefs: [], updatedAt: new Date().toISOString() },
        { id: "CASE-2", hypothesis: "SSRF via webhook", asset: "example.edu", method: "POST", path: "/hooks", identity: "", expected: "metadata blocked", observed: "", status: "planned", evidenceRefs: [], updatedAt: new Date().toISOString() },
      ],
    };
    const firstSync = await syncCasesToLedger(base, dir);
    assert.equal(firstSync.synced, 2);

    // Second sync must not duplicate intents.
    await syncCasesToLedger(base, dir);

    let store = new SQLiteEvidenceStore(defaultEvidenceDbPath(dir));
    store.initSync();
    try {
      const intents = store.listIntents("eng-sync");
      assert.equal(intents.length, 2);
      const case1 = store.findIntentByExternalRef("eng-sync", "case:CASE-1");
      assert.equal(case1?.status, "claimed");
      assert.equal(case1?.worker, "alice");
      assert.equal(store.findIntentByExternalRef("eng-sync", "case:CASE-2")?.status, "open");
    } finally {
      store.close();
    }

    const confirmed: SecurityState = {
      ...base,
      cases: base.cases.map(c => c.id === "CASE-1"
        ? { ...c, status: "confirmed" as const, observed: "bob read alice invoice (200)", evidenceRefs: ["evidence/inv1-bob.json"] }
        : c),
    };
    await syncCasesToLedger(confirmed, dir);

    store = new SQLiteEvidenceStore(defaultEvidenceDbPath(dir));
    store.initSync();
    try {
      const case1 = store.findIntentByExternalRef("eng-sync", "case:CASE-1");
      assert.equal(case1?.status, "concluded");
      assert.equal(case1?.conclusion, "bob read alice invoice (200)");
      assert.deepEqual(case1?.evidenceRefs, ["evidence/inv1-bob.json"]);
      assert.equal(store.listIntents("eng-sync").length, 2, "still exactly one intent per case");
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("recordExecutionInLedger writes facts and machine coverage; no-ops without engagement or on blocked runs", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-record-"));
  try {
    const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1", allowedHosts: ["example.edu"] }, new Date());
    await saveEngagement(engagement, dir);

    const execution = {
      status: "success",
      capability: "web.js-mining",
      provider: { id: "native-js-mining", parserVersion: "1" },
      invocationId: "inv-record-1",
      evidencePath: "/tmp/evidence/inv-record-1.json",
      observations: [
        { kind: "js_bundle", confidence: "OBSERVED", key: "k", target: "https://example.edu/app.js", attributes: { endpointCount: 3 }, recordIndex: 0 },
      ],
      coverage: {
        intended: ["example.edu"],
        attempted: ["example.edu"],
        completed: ["example.edu"],
        skipped: [],
        unresolved: [],
        blindSpots: [],
      },
    } as unknown as Parameters<typeof recordExecutionInLedger>[0];

    const recorded = await recordExecutionInLedger(execution, dir);
    assert.deepEqual(recorded, { ledgerFacts: 1, ledgerCoverage: 2 });

    const store = new SQLiteEvidenceStore(defaultEvidenceDbPath(dir));
    store.initSync();
    try {
      const facts = store.listFacts(engagement.id);
      assert.equal(facts.length, 1);
      assert.equal(facts[0].kind, "js_bundle");
      assert.equal(facts[0].source, "native-js-mining");
      assert.equal(facts[0].evidenceRef, "/tmp/evidence/inv-record-1.json");
      const coverage = store.listCoverage(engagement.id);
      assert.equal(coverage.some(r => r.surface === "example.edu" && r.riskClass === "web.js-mining" && r.status === "covered" && r.provenance === "machine"), true);
    } finally {
      store.close();
    }

    // Blocked executions and engagement-less cwds record nothing.
    const blocked = { ...execution, status: "blocked" } as typeof execution;
    assert.equal(await recordExecutionInLedger(blocked, dir), null);
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-empty-"));
    try {
      assert.equal(await recordExecutionInLedger(execution, emptyDir), null);
      await assert.rejects(() => fs.access(defaultEvidenceDbPath(emptyDir)), "no DB is created without an engagement");
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true });
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

import { redactSecrets } from "../src/security/redactSecrets";

test("redactSecrets covers JSON, assignment, bearer, known-token, and URL-credential shapes", () => {
  assert.equal(redactSecrets('{"password":"hunter2-fake"}').includes("hunter2-fake"), false);
  assert.equal(redactSecrets("Authorization: Bearer abcdefgh123456").includes("abcdefgh123456"), false);
  assert.equal(redactSecrets("key AKIAIOSFODNN7EXAMPLE end").includes("AKIAIOSFODNN7EXAMPLE"), false);
  assert.equal(redactSecrets("password=fake-secret-1 token: 'tok-12345678'").includes("fake-secret-1"), false);
  assert.equal(redactSecrets("password=fake-secret-1").includes("<redacted>"), true);
  assert.equal(redactSecrets("https://user:pass123@example.edu/x").includes("pass123"), false);
  assert.equal(redactSecrets("ordinary text about tokens and passwords in general").includes("<redacted>"), false, "plain prose mentions are not redacted");
});

test("ledger writer redacts secret-shaped observation attributes before persisting facts", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-ledger-redact-"));
  try {
    const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1", allowedHosts: ["example.edu"] }, new Date());
    await saveEngagement(engagement, dir);
    const execution = {
      status: "success",
      capability: "auth.session-matrix",
      provider: { id: "native-session-matrix", parserVersion: "1" },
      invocationId: "inv-redact-1",
      evidencePath: "/tmp/evidence/inv-redact-1.json",
      observations: [
        {
          kind: "authz_cross_access",
          confidence: "OBSERVED",
          key: "k",
          target: "https://user:fakeurlpass@example.edu/api/invoices/1",
          attributes: { password: "fake-password-12345", note: "api_key=zzz-fake-secret", verdict: "supported" },
          recordIndex: 0,
        },
      ],
      coverage: { intended: [], attempted: ["example.edu"], completed: ["example.edu"], skipped: [], unresolved: [], blindSpots: [] },
    } as unknown as Parameters<typeof recordExecutionInLedger>[0];

    const recorded = await recordExecutionInLedger(execution, dir);
    assert.equal(recorded?.ledgerFacts, 1);

    const store = new SQLiteEvidenceStore(defaultEvidenceDbPath(dir));
    store.initSync();
    try {
      const facts = store.listFacts(engagement.id);
      assert.equal(facts.length, 1);
      assert.equal(facts[0].text.includes("fake-password-12345"), false);
      assert.equal(facts[0].text.includes("zzz-fake-secret"), false);
      assert.equal(facts[0].subject.includes("fakeurlpass"), false);
      assert.match(facts[0].text, /<redacted>/);
      assert.match(facts[0].text, /supported/, "non-secret observation content is preserved");
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
