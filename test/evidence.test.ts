import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SQLiteEvidenceStore } from "../src/security/evidence/db";
import { writeEvidenceFile } from "../src/tools/security";

test("evidence artifacts are indexed by engagement with a verifiable hash", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-evidence-"));
  const dbPath = path.join(root, "index.sqlite");
  const payload = {
    tool: "http_probe",
    engagement: "eng-evidence-test",
    request: { url: "https://example.test/account" },
    status: 403,
    body: "Access denied",
  };

  try {
    const artifactPath = await writeEvidenceFile("example.test", payload, root, dbPath);
    const artifact = await fs.readFile(artifactPath, "utf8");
    assert.equal((await fs.stat(artifactPath)).mode & 0o777, 0o600);
    assert.match(artifact, /"fidelity": "sanitized display evidence"/);
    const store = new SQLiteEvidenceStore(dbPath);
    try {
      await store.init();
      const [record] = store.getByEngagement("eng-evidence-test");
      assert.ok(record);
      assert.equal(record.kind, "http");
      assert.equal(record.target, "https://example.test/account");
      assert.equal(record.status, "403");
      assert.equal(record.artifactPath, artifactPath);
      assert.equal(record.artifactHash, createHash("sha256").update(artifact).digest("hex"));
      assert.equal(record.evidenceText.includes("Access denied"), false);
    } finally {
      store.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
