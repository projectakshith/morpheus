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
import type { EgressProfile } from "../src/security/runtime/stealthEgress";
import { dispatchEgress } from "../src/security/runtime/egressDispatch";
import type { BoundedProcessResult } from "../src/security/runtime/processRunner";

/**
 * Provider dispatch under a bound egress profile.
 *
 * The captures in test/egressTransport.test.ts prove the data plane works.
 * These tests cover the other half: a provider may only run when its own
 * declared transport capability can carry the bound route, and the argv it
 * receives is built by the runtime — never by the model.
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
  id: "eng-socks",
  route: "socks5h",
  endpoint: "socks5h://127.0.0.1:19070",
  dnsPolicy: "remote-only",
  requirement: "proxy-required",
};

const directProfile: EgressProfile = {
  schemaVersion: 1,
  id: "eng-direct",
  route: "direct",
  dnsPolicy: "system",
  requirement: "direct-allowed",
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

async function harness(egress?: { profile: EgressProfile }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-dispatch-"));
  const calls: Array<{ executable: string; argv: string[] }> = [];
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
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
    runProcess: async options => {
      calls.push({ executable: options.executable, argv: [...options.argv] });
      return processResult();
    },
    ...(egress ? { egress } : {}),
  };
  return { deps, calls, root };
}

const HTTPX_ARGS = { targets: ["example.edu"] };

test("a provider is blocked before spawn when its transport cannot carry the required route", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({ profile: socksProfile });

  // nmap exposes no proxy option at all (captured from `nmap --help`), so a
  // proxy-required profile cannot be satisfied by it. Its schema also requires
  // an explicit port list, so the refusal must land before that matters.
  const result = await executeReconCapability({
    capability: "network.services",
    invocationId: "dispatch-1",
    arguments: { hosts: ["example.edu"], ports: [80, 443] },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_UNSUPPORTED");
  assert.equal(calls.length, 0, "a blocked route must never reach the process runner");
});

test("a socks5-capable provider receives the bound proxy argument from the runtime", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({ profile: socksProfile });

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "dispatch-2",
    arguments: HTTPX_ARGS,
    cwd: process.cwd(),
  }, deps);

  assert.notEqual(result.status, "blocked", JSON.stringify(result.diagnostics));
  assert.equal(calls.length, 1);
  const argv = calls[0].argv;
  const flag = argv.indexOf("-proxy");
  assert.notEqual(flag, -1, `httpx argv must carry the proxy: ${argv.join(" ")}`);
  assert.equal(argv[flag + 1], "socks5h://127.0.0.1:19070");
});

test("a provider that resolves names locally is refused under a remote-only policy", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({ profile: socksProfile });

  // Captured: `naabu -host localhost -proxy 127.0.0.1:PORT` made the proxy
  // connect to `127.0.0.1:18080`, so naabu resolved the name itself and the
  // proxy only ever saw an address. Under a policy that requires the proxy to
  // resolve names, that is a DNS leak and the provider must not run.
  const result = await executeReconCapability({
    capability: "network.ports",
    invocationId: "dispatch-3",
    arguments: { hosts: ["example.edu"], topPorts: "100", scanType: "connect" },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_LEAK_DETECTED");
  assert.equal(calls.length, 0, "a name-resolving provider must not spawn under a remote-only route");
});

test("a host-port proxy form renders without a scheme", () => {
  // naabu documents `-proxy string  socks5 proxy (ip[:port] / fqdn[:port])`.
  // Rendering is asserted directly so the captured form stays pinned even when
  // that particular provider is refused by the DNS policy.
  const decision = dispatchEgress({
    profile: socksProfile,
    egress: {
      httpProxy: false, socks5RemoteDns: true, namespace: false,
      tcp: true, udp: false, rawSockets: false,
      remoteDns: true,
      proxyArgument: { flag: "-proxy", form: "host-port" },
    },
    args: {},
  });

  assert.equal(decision.allowed, true, JSON.stringify(decision));
  assert.deepEqual(decision.allowed && decision.dispatch.proxyArgv, ["-proxy", "127.0.0.1:19070"]);
});

test("a SYN scan is refused under a proxy route instead of silently sending direct packets", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({ profile: socksProfile });

  const result = await executeReconCapability({
    capability: "network.ports",
    invocationId: "dispatch-4",
    arguments: { hosts: ["example.edu"], topPorts: "100", scanType: "syn" },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_UNSUPPORTED");
  assert.equal(calls.length, 0);
});

test("a direct profile injects no proxy argument", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({ profile: directProfile });

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "dispatch-5",
    arguments: HTTPX_ARGS,
    cwd: process.cwd(),
  }, deps);

  assert.notEqual(result.status, "blocked", JSON.stringify(result.diagnostics));
  assert.equal(calls[0].argv.includes("-proxy"), false);
  assert.equal(result.egress?.route, "direct");
  assert.equal(result.egress?.directFallback, false);
});

test("an authenticated route is refused for spawned providers rather than exposing argv credentials", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness({
    profile: { ...socksProfile, id: "eng-auth", credentialRef: "proxy-credential" },
  });

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "dispatch-6",
    arguments: HTTPX_ARGS,
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_UNSUPPORTED");
  assert.match(result.diagnostics[0]!.message, /credential/);
  assert.equal(calls.length, 0, "no process may be spawned with a secret in argv");
});

test("the execution carries a sanitized route receipt and no endpoint", async () => {
  resetBudgetLedgers();
  const { deps } = await harness({ profile: socksProfile });

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "dispatch-7",
    arguments: HTTPX_ARGS,
    cwd: process.cwd(),
  }, deps);

  assert.ok(result.egress, "a bound route must be recorded");
  assert.equal(result.egress!.profileId, "eng-socks");
  assert.match(result.egress!.profileFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(result.egress!.dnsPolicy, "remote-only");
  assert.equal(result.egress!.directFallback, false);
  assert.ok(
    !JSON.stringify(result.egress).includes("19070"),
    "the receipt must not disclose the proxy endpoint",
  );
});

test("no egress profile leaves the existing direct behaviour untouched", async () => {
  resetBudgetLedgers();
  const { deps, calls } = await harness();

  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "dispatch-8",
    arguments: HTTPX_ARGS,
    cwd: process.cwd(),
  }, deps);

  assert.notEqual(result.status, "blocked", JSON.stringify(result.diagnostics));
  assert.equal(calls[0].argv.includes("-proxy"), false);
  assert.equal(result.egress, undefined);
});
