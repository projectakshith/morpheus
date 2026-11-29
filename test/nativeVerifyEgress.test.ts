import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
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
import { freePort, SOCKS_SKIP, startOrigin, startSocksProxy } from "./helpers/egressLab";

/**
 * Native HTTP verification over a bound egress route.
 *
 * The transport tests prove the data plane; these prove that the verifier — the
 * capability that decides whether a lead is attributable — actually runs on the
 * bound route instead of the host's default network path.
 *
 * The witness is again the proxy's own log: only the proxy can testify that it
 * resolved the target name.
 */

const NOW = new Date();

function engagementFor(hosts: string[]) {
  return createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["example.edu", ...hosts],
    allowPrivateTargets: true,
    permittedEffects: ["read-only"],
  }, NOW);
}

async function harness(profile?: EgressProfile) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-verify-egress-"));
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagementFor(["127.0.0.1", "localhost"]),
    // A native provider must never resolve a binary.
    resolveProviderTool: () => { throw new Error("native provider must not resolve a binary"); },
    verifyProviderTool: async () => { throw new Error("native provider must not verify a binary"); },
    ledgerFor: () => new BudgetLedger({
      requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
    }),
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
    ...(profile ? { egress: { profile } } : {}),
  };
  return { deps, root };
}

function profileFor(port: number, extra: Partial<EgressProfile> = {}): EgressProfile {
  return {
    schemaVersion: 1,
    id: "verify-socks",
    route: "socks5h",
    endpoint: `socks5h://127.0.0.1:${port}`,
    dnsPolicy: "remote-only",
    requirement: "proxy-required",
    ...extra,
  };
}

test("native verification runs on the bound route and resolves at the proxy", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>admin panel</body></html>");
  });
  const proxy = await startSocksProxy();
  try {
    resetBudgetLedgers();
    const { deps } = await harness(profileFor(proxy.port));
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-egress-1",
      // localhost, not 127.0.0.1: there is no name to resolve otherwise, so the
      // remote-DNS property could not be observed.
      arguments: { url: `http://localhost:${origin.port}/admin`, matchText: "admin panel" },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    const verification = result.observations.find(item => item.kind === "http_verification");
    assert.ok(verification, "a verification observation must be produced");
    assert.equal(verification!.attributes.status, 200);
    assert.equal(verification!.attributes.markerFound, true);
    assert.equal(verification!.attributes.verdict, "unresolved");

    assert.ok(
      proxy.log.some(line => line.includes(`connected to localhost:${origin.port}`)),
      `the verifier did not route through the proxy; proxy log=${JSON.stringify(proxy.log)}`,
    );
    assert.equal(result.egress?.route, "socks5h");
    assert.equal(result.egress?.directFallback, false);
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("an unavailable route fails the verification closed without touching the target", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const deadPort = await freePort();
  try {
    resetBudgetLedgers();
    const { deps } = await harness(profileFor(deadPort));
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-egress-2",
      arguments: { url: `http://localhost:${origin.port}/admin`, matchText: "anything" },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "blocked");
    assert.equal(result.diagnostics[0]?.code, "EGRESS_UNAVAILABLE");
    assert.equal(
      origin.hits,
      0,
      "an unavailable route must never degrade to a direct request to the target",
    );
  } finally {
    await origin.close();
  }
});

test("a credentialed native route is allowed and never leaks the secret into evidence", { skip: SOCKS_SKIP }, async () => {
  const origin = await startOrigin();
  const proxy = await startSocksProxy({ username: "nativeuser", password: "native-secret" });
  const secret = "native-secret";
  try {
    resetBudgetLedgers();
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-verify-cred-"));
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(["127.0.0.1", "localhost"]),
      resolveProviderTool: () => { throw new Error("native provider must not resolve a binary"); },
      verifyProviderTool: async () => { throw new Error("native provider must not verify a binary"); },
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
      }),
      writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
      egress: {
        profile: profileFor(proxy.port, { id: "verify-auth", credentialRef: "native-credential" }),
        // Unlike a spawned provider, an in-process call never puts the secret in
        // argv, so a credentialed route is usable here.
        resolveCredential: ref => (ref === "native-credential"
          ? { username: "nativeuser", password: secret }
          : null),
      },
    };

    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-egress-3",
      arguments: { url: `http://localhost:${origin.port}/`, matchText: "origin-ok" },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.egress?.authenticated, true);
    assert.ok(
      !JSON.stringify(result).includes(secret),
      "credential material must never reach the execution record",
    );
  } finally {
    await proxy.close();
    await origin.close();
  }
});

test("without a bound profile the verifier keeps its direct behaviour", async () => {
  const origin = await startOrigin((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("direct-ok");
  });
  try {
    resetBudgetLedgers();
    const { deps } = await harness();
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-egress-4",
      arguments: { url: `http://127.0.0.1:${origin.port}/`, matchText: "direct-ok" },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.egress, undefined);
    assert.equal(origin.hits, 1);
  } finally {
    await origin.close();
  }
});

test("a namespace route is refused by the native verifier instead of running direct", async () => {
  resetBudgetLedgers();
  const { deps } = await harness({
    schemaVersion: 1,
    id: "verify-netns",
    route: "wireguard-netns",
    dnsPolicy: "namespace-only",
    requirement: "isolated-required",
  });

  const result = await executeReconCapability({
    capability: "http.verify",
    invocationId: "verify-egress-5",
    arguments: { url: "http://127.0.0.1:1/", matchText: "x" },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "EGRESS_UNSUPPORTED");
});

test("the verifier no longer buffers a whole body before applying its cap", async () => {
  // 4 MiB response, 512 KiB cap. A buffering implementation would read it all.
  const chunk = Buffer.alloc(1024 * 1024, 0x61);
  const origin = await startOrigin((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(Buffer.concat([chunk, chunk, chunk, chunk]));
  });
  try {
    resetBudgetLedgers();
    const { deps } = await harness();
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-egress-6",
      arguments: { url: `http://127.0.0.1:${origin.port}/big` },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    const verification = result.observations.find(item => item.kind === "http_verification");
    assert.equal(verification!.attributes.truncated, true);
    assert.equal(verification!.attributes.bodyLength, 512 * 1024);
  } finally {
    await origin.close();
  }
});
