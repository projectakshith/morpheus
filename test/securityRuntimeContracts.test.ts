import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalHash,
  validateArtifactManifest,
  validateCoverage,
  validateExecutionPlan,
  type ArtifactManifest,
  type Coverage,
  type ExecutionPlan,
} from "../src/security/runtime/contracts";

const artifact: ArtifactManifest = {
  schemaVersion: 1,
  id: "artifact:stdout-1",
  kind: "provider-stdout",
  path: ".morpheus/artifacts/run-1/stdout.jsonl",
  sha256: "a".repeat(64),
  sizeBytes: 42,
  contentType: "application/x-ndjson",
  createdAt: "2026-03-22T10:00:00.000Z",
  sensitivity: "internal",
};

const coverage: Coverage = {
  schemaVersion: 1,
  intended: ["a.example", "b.example"],
  attempted: ["a.example", "b.example"],
  completed: ["a.example"],
  skipped: [],
  unresolved: ["b.example"],
  blindSpots: ["UDP not assessed"],
};

const plan: ExecutionPlan = {
  schemaVersion: 1,
  id: "plan-1",
  taskId: "task-1",
  canonicalTaskDigest: "b".repeat(64),
  contractHash: "c".repeat(64),
  proposalHash: "d".repeat(64),
  egressProfileFingerprint: "e".repeat(64),
  capability: "dns.resolve",
  provider: { id: "dnsx", version: "1.2.2", parserVersion: "1" },
  executable: "dnsx",
  argv: ["-json", "-silent"],
  targetRefs: ["example.com"],
  effects: ["observe"],
  budget: { requests: 2, durationMs: 30_000, dataBytes: 1_000_000, concurrency: 2, targets: 2 },
  artifactDirectory: ".morpheus/artifacts/run-1",
  createdAt: "2026-03-22T10:00:00.000Z",
};

test("canonical hashes are stable across object key order", () => {
  assert.equal(canonicalHash({ b: 2, a: { d: 4, c: 3 } }), canonicalHash({ a: { c: 3, d: 4 }, b: 2 }));
  assert.match(canonicalHash(plan), /^[a-f0-9]{64}$/);
});

test("artifact manifests require safe relative paths and matching metadata shapes", () => {
  assert.deepEqual(validateArtifactManifest(artifact), []);
  assert.match(validateArtifactManifest({ ...artifact, path: "../../secret" }).join(), /path/);
  assert.match(validateArtifactManifest({ ...artifact, sha256: "bad" }).join(), /sha256/);
  assert.match(validateArtifactManifest({ ...artifact, sizeBytes: -1 }).join(), /sizeBytes/);
});

test("coverage enforces disjoint terminal sets and denominator membership", () => {
  assert.deepEqual(validateCoverage(coverage), []);
  assert.match(validateCoverage({ ...coverage, completed: ["a.example"], unresolved: ["a.example"] }).join(), /both completed and unresolved/);
  assert.match(validateCoverage({ ...coverage, attempted: ["outside.example"] }).join(), /not in intended/);
  assert.match(validateCoverage({ ...coverage, attempted: ["a.example"], completed: ["b.example"], unresolved: [] }).join(), /completed item .* was not attempted/);
});

test("execution plans bind hashes, bounded budgets, safe argv, route fingerprint, and artifact paths", () => {
  assert.deepEqual(validateExecutionPlan(plan), []);
  assert.match(validateExecutionPlan({ ...plan, egressProfileFingerprint: "short" }).join(), /egressProfileFingerprint/);
  assert.match(validateExecutionPlan({ ...plan, argv: ["-json", "line1\nline2"] }).join(), /unsafe argv/);
  assert.match(validateExecutionPlan({ ...plan, executable: "/tmp/dnsx" }).join(), /executable/);
  assert.match(validateExecutionPlan({ ...plan, budget: { ...plan.budget, concurrency: 0 } }).join(), /concurrency/);
  assert.match(validateExecutionPlan({ ...plan, proposalHash: "short" }).join(), /proposalHash/);
  assert.match(validateExecutionPlan({ ...plan, egressProfileFingerprint: undefined }).join(), /egressProfileFingerprint/);
});

test("validation does not mutate runtime records", () => {
  const before = structuredClone(plan);
  validateExecutionPlan(plan);
  assert.deepEqual(plan, before);
});
