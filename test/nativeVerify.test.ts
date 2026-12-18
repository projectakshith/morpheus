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
import { resolveDriver } from "../src/security/providers/registry";
import { httpVerifyDriver } from "../src/security/providers/nativeVerify";

const NOW = new Date();

/**
 * A native provider runs in-process: no binary, no spawn, no tool requirement.
 * That is the whole point — verification must be available on a host where the
 * scanner that produced the lead is not installed.
 *
 * These tests exercise a real local HTTP server so the verdict is derived from
 * observed responses rather than a fixture.
 */
function engagementFor(port: number) {
  return createEngagement({
    target: "127.0.0.1",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["127.0.0.1"],
    allowPrivateTargets: true,
    permittedEffects: ["read-only"],
  }, NOW);
}

async function harness(port: number) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-verify-"));
  const engagement = engagementFor(port);
  const ledger = new BudgetLedger({
    requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
  });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    // A native provider must never require a binary. If the executor tries to
    // resolve one, this throws and the test fails loudly.
    resolveProviderTool: () => { throw new Error("native provider must not resolve a binary"); },
    verifyProviderTool: async () => { throw new Error("native provider must not verify a binary"); },
    ledgerFor: () => ledger,
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
  };
  return { deps, root, ledger, engagement };
}

async function withServer(
  handler: http.RequestListener,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test("a native provider is registered without a tool requirement", () => {
  const entry = resolveDriver("http.verify");
  assert.ok(entry, "http.verify must be registered");
  assert.equal(entry!.driver.id, "native-http-verify");
  assert.equal(entry!.family, "native");
  // No external binary: the requirement must not name an executable.
  assert.deepEqual(entry!.requirement.executables, []);
  assert.equal(httpVerifyDriver.native !== undefined, true);
  assert.equal(httpVerifyDriver.schema.additionalProperties, false);
});

test("verification with no control is reported as unresolved, never confirmed", async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>admin panel</body></html>");
  }, async baseUrl => {
    resetBudgetLedgers();
    const { deps } = await harness(0);
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-1",
      arguments: { url: `${baseUrl}/admin`, matchText: "admin panel" },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    const verification = result.observations.find(item => item.kind === "http_verification");
    assert.ok(verification, "a verification observation must be produced");
    assert.equal(verification!.attributes.verdict, "unresolved");
    assert.equal(verification!.attributes.status, 200);
    assert.equal(verification!.attributes.markerFound, true);
    assert.equal(verification!.attributes.hasControl, false);
  });
});

test("a control response that differs turns a lead into supported evidence", async () => {
  await withServer((req, res) => {
    // Only the object route discloses the record; the control does not.
    if ((req.url ?? "").startsWith("/api/users/1")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: 1, email: "victim@example.edu", role: "admin" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: 2, email: "other@example.edu", role: "user" }));
  }, async baseUrl => {
    resetBudgetLedgers();
    const { deps } = await harness(0);
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-2",
      arguments: {
        url: `${baseUrl}/api/users/1`,
        controlUrl: `${baseUrl}/api/users/2`,
        matchText: "victim@example.edu",
      },
      cwd: process.cwd(),
    }, deps);

    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    const verification = result.observations.find(item => item.kind === "http_verification");
    assert.ok(verification);
    assert.equal(verification!.attributes.verdict, "supported");
    assert.equal(verification!.attributes.markerFound, true);
    assert.equal(verification!.attributes.controlMarkerFound, false);
    assert.equal(verification!.attributes.hasControl, true);
    assert.notEqual(verification!.attributes.bodySha256, verification!.attributes.controlBodySha256);
  });
});

test("a control that behaves identically contradicts the lead", async () => {
  await withServer((_req, res) => {
    // Both routes return the same public page: the "leak" is just a shared
    // template, so the control refutes it.
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body>welcome</body></html>");
  }, async baseUrl => {
    resetBudgetLedgers();
    const { deps } = await harness(0);
    const result = await executeReconCapability({
      capability: "http.verify",
      invocationId: "verify-3",
      arguments: {
        url: `${baseUrl}/api/users/1`,
        controlUrl: `${baseUrl}/api/users/2`,
        matchText: "welcome",
      },
      cwd: process.cwd(),
    }, deps);

    const verification = result.observations.find(item => item.kind === "http_verification");
    assert.ok(verification);
    assert.equal(verification!.attributes.verdict, "contradicted");
    assert.equal(verification!.attributes.controlMarkerFound, true);
  });
});

test("an out-of-scope URL is blocked before any request is sent", async () => {
  resetBudgetLedgers();
  const { deps } = await harness(0);
  const result = await executeReconCapability({
    capability: "http.verify",
    invocationId: "verify-4",
    arguments: { url: "https://not-in-scope.example.com/x" },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0]?.code, "OUT_OF_SCOPE");
});

test("a connection failure is a diagnostic, not a silent success", async () => {
  resetBudgetLedgers();
  const { deps } = await harness(0);
  const result = await executeReconCapability({
    capability: "http.verify",
    invocationId: "verify-5",
    arguments: { url: "http://127.0.0.1:1/nothing" },
    cwd: process.cwd(),
  }, deps);

  assert.notEqual(result.status, "success");
  assert.equal(result.observations.filter(item => item.kind === "http_verification").length, 0);
  assert.ok(result.diagnostics.length > 0, "a failed verification must explain itself");
});
