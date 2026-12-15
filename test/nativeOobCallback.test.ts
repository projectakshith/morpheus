import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { oobCallbackDriver } from "../src/security/providers/nativeOobCallback";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();

function engagementFor() {
  return createEngagement({
    target: "127.0.0.1",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["127.0.0.1"],
    allowPrivateTargets: true,
    permittedEffects: ["read-only", "external"],
  }, NOW);
}

/** Simulates a target that fetches the supplied URL server-side (SSRF-shaped). */
async function startSsrfTarget(): Promise<{ template: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const fetched = url.searchParams.get("u") ?? "";
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("triggered");
    if (fetched.startsWith("http://127.0.0.1:")) {
      void fetch(fetched, { headers: { "x-probe-secret": "should-never-be-persisted" } }).catch(() => undefined);
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { template: `http://127.0.0.1:${port}/fetch?u={callback}`, close: () => server.close() };
}

async function startIgnorantTarget(): Promise<{ template: string; close: () => void }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { template: `http://127.0.0.1:${port}/fetch?u={callback}`, close: () => server.close() };
}

test("oob.callbacks is registered as a native capability with no binary", () => {
  const entry = resolveDriver("oob.callbacks");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-oob-callback");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("build requires the {callback} placeholder", () => {
  assert.throws(
    () => oobCallbackDriver.build({ url: "https://example.edu/fetch?u=x" }, { workspaceRoot: "/tmp" }),
    /must contain the literal \{callback\} placeholder/,
  );
  assert.throws(() => oobCallbackDriver.build({}, { workspaceRoot: "/tmp" }), /url is required/);
  const invocation = oobCallbackDriver.build(
    { url: "https://example.edu/fetch?u={callback}" },
    { workspaceRoot: "/tmp" },
  );
  assert.deepEqual(invocation.targets, ["https://example.edu/fetch"]);
});

test("a server-side fetch of the callback URL is recorded as a supported hit", async () => {
  const { template, close } = await startSsrfTarget();
  try {
    const result = await oobCallbackDriver.native!.run({
      args: { url: template, waitMs: 2000 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.verdict, "supported");
    assert.equal(attrs.hitCount, 1);
    const hits = attrs.hits as Array<{ method: string; headerNames: string[] }>;
    assert.equal(hits[0].method, "GET");
    assert.match(result.notes[0], /called back 1 time/);
    assert.equal(JSON.stringify(result).includes("should-never-be-persisted"), false, "callback header values are never persisted");
    assert.equal((hits[0] as { path: string }).path, "/", "callback nonce prefix is stripped from recorded hit paths");
  } finally {
    close();
  }
});

test("no callback within the window yields zero hits, reported as contradicted", async () => {
  const { template, close } = await startIgnorantTarget();
  try {
    const result = await oobCallbackDriver.native!.run({
      args: { url: template, waitMs: 1200 },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "contradicted");
    assert.equal(result.observations[0].attributes.hitCount, 0);
    assert.match(result.notes.join("\n"), /does not prove/);
  } finally {
    close();
  }
});

test("the executor runs oob.callbacks end to end", async () => {
  resetBudgetLedgers();
  const { template, close } = await startSsrfTarget();
  try {
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 120_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "oob.callbacks",
      invocationId: "oob-1",
      arguments: { url: template, waitMs: 3000 },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.verdict, "supported");
    assert.equal(result.observations[0]?.attributes.hitCount, 1);
  } finally {
    close();
  }
});
