import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import {
  executeReconCapability,
  resetBudgetLedgers,
  type ReconExecutionDeps,
} from "../src/security/runtime/reconExecutor";
import { saveEgressProfile } from "../src/security/runtime/egressProfile";
import type { BoundedProcessResult } from "../src/security/runtime/processRunner";
import type { EgressProfile } from "../src/security/runtime/stealthEgress";

/**
 * Arming a route from configuration.
 *
 * A profile saved in the engagement workspace must take effect with no extra
 * wiring in any tool factory: every capability goes through one executor, so
 * the route is resolved there, once. A broken profile must block rather than
 * silently degrade to direct traffic.
 */

const NOW = new Date();
const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  maxTotalRequests: 5000,
  allowedHosts: ["example.edu"],
  allowPrivateTargets: true,
}, NOW);

const socksProfile: EgressProfile = {
  schemaVersion: 1,
  id: "workspace-socks",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:19070",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

function processResult(): BoundedProcessResult {
  const artifact = (name: string) => ({ path: `/tmp/${name}`, sha256: "a".repeat(64), sizeBytes: 2, totalBytes: 2, truncated: false });
  return {
    id: "run-1",
    status: "completed",
    exitCode: 0,
    signal: null,
    startedAt: NOW.toISOString(),
    completedAt: NOW.toISOString(),
    durationMs: 5,
    stdout: artifact("out"),
    stderr: artifact("err"),
  };
}

async function harness(cwd: string) {
  const evidence = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-evidence-"));
  const calls: Array<{ executable: string; argv: string[] }> = [];
  const evidencePayloads: unknown[] = [];
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: requirement => ({
      tool: requirement.tool,
      executablePath: `/usr/local/bin/${requirement.executables[0]}`,
      executable: requirement.executables[0],
      env: {},
      missingEnv: [],
      source: "path" as const,
      notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "1.0.0" }),
    ledgerFor: () => new BudgetLedger({
      requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
    }),
    writeEvidence: async (_host, payload, invocationId) => {
      evidencePayloads.push(payload);
      return path.join(evidence, `${invocationId}.json`);
    },
    runProcess: async options => {
      calls.push({ executable: options.executable, argv: [...options.argv] });
      return processResult();
    },
  };
  return { deps, calls, evidencePayloads };
}

test("a profile saved in the workspace arms the route with no caller wiring", async () => {
  resetBudgetLedgers();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-"));
  await saveEgressProfile(socksProfile, cwd);
  const { deps, calls, evidencePayloads } = await harness(cwd);

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "route-1",
    arguments: { targets: ["example.edu"] },
    cwd,
  }, deps);

  assert.notEqual(result.status, "blocked", JSON.stringify(result.diagnostics));
  assert.equal(result.egress?.profileId, "workspace-socks");
  assert.equal(result.egress?.route, "socks5h");
  assert.equal(calls[0].argv.includes("-proxy"), true);
  const evidence = evidencePayloads[0] as Record<string, unknown>;
  assert.deepEqual(evidence.egress, result.egress);
  assert.equal(evidence.egressPreflight !== undefined, true);
  assert.equal((evidence.egressPreflight as Record<string, unknown>).profileFingerprint, result.egress?.profileFingerprint);
  assert.equal(JSON.stringify(evidence).includes("19070"), false, "evidence must not expose the proxy endpoint");
});

test("a broken profile file blocks execution instead of running direct", async () => {
  resetBudgetLedgers();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-bad-"));
  await fs.mkdir(path.join(cwd, ".morpheus"), { recursive: true });
  await fs.writeFile(path.join(cwd, ".morpheus", "egress.json"), "{ nope", "utf8");
  const { deps, calls } = await harness(cwd);

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "route-2",
    arguments: { targets: ["example.edu"] },
    cwd,
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_PROFILE_INVALID");
  assert.equal(calls.length, 0, "a broken route must never reach the process runner");
});

test("a provider that cannot carry the workspace route is refused, not run direct", async () => {
  resetBudgetLedgers();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-incapable-"));
  await saveEgressProfile(socksProfile, cwd);
  const { deps, calls } = await harness(cwd);

  const result = await executeReconCapability({
    capability: "network.services",
    invocationId: "route-3",
    arguments: { hosts: ["example.edu"], ports: [80] },
    cwd,
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_UNSUPPORTED");
  assert.equal(calls.length, 0);
});

test("no profile file keeps the existing direct behaviour untouched", async () => {
  resetBudgetLedgers();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-none-"));
  const { deps, calls } = await harness(cwd);

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "route-4",
    arguments: { targets: ["example.edu"] },
    cwd,
  }, deps);

  assert.notEqual(result.status, "blocked", JSON.stringify(result.diagnostics));
  assert.equal(result.egress, undefined);
  assert.equal(calls[0].argv.includes("-proxy"), false);
});

test("an explicit caller route still wins over the stored profile", async () => {
  resetBudgetLedgers();
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-route-explicit-"));
  await saveEgressProfile(socksProfile, cwd);
  const { deps } = await harness(cwd);

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "route-5",
    arguments: { targets: ["example.edu"] },
    cwd,
  }, {
    ...deps,
    egress: {
      profile: { ...socksProfile, id: "caller-override" },
    },
  });

  assert.equal(result.egress?.profileId, "caller-override");
});
