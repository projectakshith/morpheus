import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { jwtVerifyDriver, decodeJwt, scanJwt } from "../src/security/providers/nativeJwt";
import { resolveDriver } from "../src/security/providers/registry";

const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT", kid: "../keys/admin" })).toString("base64url");
const claims = Buffer.from(JSON.stringify({ sub: "operator", role: "admin" })).toString("base64url");
const token = `${header}.${claims}.x`;
const tokenFingerprint = createHash("sha256").update(token).digest("hex");
const NOW = new Date("2026-01-01T00:00:00.000Z");

const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  allowedHosts: ["example.edu"],
  allowPrivateTargets: true,
  maxTotalRequests: 5000,
}, NOW);

test("jwt.verify is registered as an offline native capability", () => {
  const entry = resolveDriver("jwt.verify");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-jwt-verify");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
  assert.equal(jwtVerifyDriver.localOnly, true);
});

test("decodeJwt parses claims without verifying the signature", () => {
  const decoded = decodeJwt(token, 1_700_000_000);
  assert.equal(decoded.algorithm, "none");
  assert.equal(decoded.signed, false);
  assert.equal(decoded.claims.role, "admin");
});

test("scanJwt classifies unsigned, missing-expiry, and key-id traversal indicators", () => {
  assert.deepEqual(scanJwt(decodeJwt(token, 1_700_000_000)), [
    "unsigned-algorithm", "missing-expiry", "untrusted-key-id",
  ]);
});

test("the native result contains only a token fingerprint and metadata", async () => {
  const result = await jwtVerifyDriver.native!.run({
    args: { token },
    engagement,
    outputDirectory: "/tmp",
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(token), false);
  assert.equal(serialized.includes(tokenFingerprint), true);
  assert.equal(serialized.includes("operator"), false, "claim values must not be persisted");
});

test("the executor accepts local-only JWT analysis without network scope or provider binary", async () => {
  resetBudgetLedgers();
  const evidence: unknown[] = [];
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    ledgerFor: () => new BudgetLedger({
      requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
    }),
    writeEvidence: async (_host, payload, invocationId) => {
      evidence.push(payload);
      return `/tmp/${invocationId}.json`;
    },
  };
  const result = await executeReconCapability({
    capability: "jwt.verify",
    invocationId: "jwt-1",
    arguments: { token },
    cwd: process.cwd(),
  }, deps);
  assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
  assert.equal(result.observations[0]?.attributes.tokenFingerprint, tokenFingerprint);
  assert.equal(JSON.stringify(evidence).includes(token), false);
});

test("malformed JWT input is rejected before native execution", async () => {
  await assert.rejects(
    () => jwtVerifyDriver.native!.run({ args: { token: "not-a-jwt" }, engagement, outputDirectory: "/tmp" }),
    /compact three-part JWT/,
  );
});
