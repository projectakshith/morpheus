import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SQLiteEvidenceStore } from "../../src/security/evidence/db";

test("SQLiteEvidenceStore initializes schema and inserts evidence rows", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-evidence-"));
  const dbPath = path.join(dir, "evidence.sqlite");
  const store = new SQLiteEvidenceStore(dbPath);

  try {
    await store.init();
    assert.equal(store.countByEngagement("eng-test"), 0);

    const rowId = store.add({
      engagementId: "eng-test",
      kind: "http",
      target: "https://example.com/api/test",
      command: "GET /api/test",
      status: "200",
      evidenceText: "HTTP/1.1 200 OK\nContent-Type: application/json\n\n{\"status\":\"ok\"}",
      artifactPath: "loot/data/resp-1.json",
      artifactHash: "sha256:abc12345",
    });

    assert.ok(rowId > 0);
    assert.equal(store.countByEngagement("eng-test"), 1);

    const records = store.getByEngagement("eng-test");
    assert.equal(records.length, 1);
    assert.equal(records[0].target, "https://example.com/api/test");
    assert.equal(records[0].kind, "http");
    assert.equal(records[0].artifactHash, "sha256:abc12345");
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
