import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  artifactHuntDriver,
  classifyArtifactPath,
} from "../src/security/providers/nativeArtifactHunt";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";

const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  allowedHosts: ["example.edu"],
  allowPrivateTargets: true,
  maxTotalRequests: 5000,
}, NOW);

async function fixtureTree(base: string): Promise<string> {
  const webroot = path.join(base, "webroot");
  await fs.mkdir(path.join(webroot, "src"), { recursive: true });
  await fs.mkdir(path.join(webroot, ".git"), { recursive: true });
  await fs.writeFile(path.join(webroot, ".env"), `AWS_KEY=${AWS_KEY}\n`);
  await fs.writeFile(path.join(webroot, "backup.sql.bak"), "INSERT INTO t VALUES (1);\n");
  await fs.writeFile(path.join(webroot, "dump.sql"), "CREATE TABLE t (id INT);\n");
  await fs.writeFile(path.join(webroot, "site.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  await fs.writeFile(path.join(webroot, "id_rsa"), "not-a-real-key-for-tests\n");
  await fs.writeFile(path.join(webroot, ".git", "config"), `[remote "origin"]\n\turl = https://example.edu/repo.git\n`);
  await fs.writeFile(path.join(webroot, ".git", "hidden.txt"), `leak should not be walked: ${AWS_KEY}\n`);
  await fs.writeFile(path.join(webroot, "src", "index.ts"), "export const x = 1;\n");
  await fs.writeFile(path.join(webroot, "src", "app.js"), "const cfg = { apiKey: 'artifact-hunt-test-secret-1' };\n");
  return webroot;
}

test("data.artifact-hunt is registered as a local-only native capability", () => {
  const entry = resolveDriver("data.artifact-hunt");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-artifact-hunt");
  assert.equal(entry!.driver.localOnly, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("classifyArtifactPath covers vcs, env, backup, dump, archive, and key material", () => {
  assert.equal(classifyArtifactPath("webroot/.git/config"), "vcs-metadata");
  assert.equal(classifyArtifactPath("webroot/.env.production"), "env-file");
  assert.equal(classifyArtifactPath("webroot/db.sql.bak"), "backup-file");
  assert.equal(classifyArtifactPath("webroot/dump.sql"), "database-dump");
  assert.equal(classifyArtifactPath("webroot/site-backup.zip"), "archive");
  assert.equal(classifyArtifactPath("webroot/id_ed25519"), "key-material");
  assert.equal(classifyArtifactPath("webroot/src/index.ts"), null);
});

test("build rejects paths outside the workspace", () => {
  assert.throws(
    () => artifactHuntDriver.build({ paths: ["../outside"] }, { workspaceRoot: "/tmp/ws" }),
    /inside the engagement workspace/,
  );
  assert.throws(
    () => artifactHuntDriver.build({}, { workspaceRoot: "/tmp/ws" }),
    /paths is required/,
  );
});

test("native run reports classified artifacts and fingerprinted secret candidates, without descending into .git", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-artifact-"));
  try {
    await fixtureTree(base);
    const result = await artifactHuntDriver.native!.run({
      args: { paths: ["webroot"] },
      engagement,
      outputDirectory: path.join(base, "out"),
      workspaceRoot: base,
    });
    const byTarget = new Map(result.observations.map(o => [o.target, o.attributes]));
    assert.equal(byTarget.get("webroot/.env")?.artifactClass, "env-file");
    assert.equal(byTarget.get("webroot/backup.sql.bak")?.artifactClass, "backup-file");
    assert.equal(byTarget.get("webroot/dump.sql")?.artifactClass, "database-dump");
    assert.equal(byTarget.get("webroot/site.zip")?.artifactClass, "archive");
    assert.equal(byTarget.get("webroot/id_rsa")?.artifactClass, "key-material");
    assert.equal(byTarget.get("webroot/.git")?.artifactClass, "vcs-metadata");
    assert.equal(byTarget.has("webroot/src/index.ts"), false, "ordinary source files produce no observation");
    assert.equal(byTarget.get("webroot/src/app.js")?.artifactClass, "secret-candidate");
    assert.equal(byTarget.has("webroot/.git/hidden.txt"), false, ".git contents are never walked");
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(AWS_KEY), false, "raw secret material must not be persisted");
    assert.equal(serialized.includes("artifact-hunt-test-secret-1"), false);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("the executor runs data.artifact-hunt end to end inside the workspace", async () => {
  resetBudgetLedgers();
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".morpheus-artifact-test-"));
  try {
    await fs.writeFile(path.join(dir, ".env"), "hello=world\n");
    await fs.writeFile(path.join(dir, "notes.txt"), "nothing here\n");
    const relative = path.relative(process.cwd(), dir);
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagement,
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "data.artifact-hunt",
      invocationId: "artifact-1",
      arguments: { paths: [relative] },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.some(o => o.attributes.artifactClass === "env-file"), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
