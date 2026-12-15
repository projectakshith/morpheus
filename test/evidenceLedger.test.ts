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
