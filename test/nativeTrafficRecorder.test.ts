import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  trafficRecorderDriver,
  sanitizeHeaders,
} from "../src/security/providers/nativeTrafficRecorder";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();
const COOKIE_SECRET = "session=super-secret-value-123";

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

async function startServer(): Promise<{ base: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/a") {
      res.writeHead(302, { location: "/b", "set-cookie": COOKIE_SECRET, "x-test": "redirect" });
      res.end("redirecting");
    } else if (url === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end("loop");
    } else if (url === "/b") {
      res.writeHead(200, { "content-type": "application/json", "x-test": "final" });
      res.end(JSON.stringify({ hello: "world" }));
    } else {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("nope");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

test("web.traffic-record is registered as a native capability with no binary", () => {
  const entry = resolveDriver("web.traffic-record");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-traffic-record");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("sanitizeHeaders redacts credential-bearing values by name only", () => {
  const clean = sanitizeHeaders({
    Authorization: "Bearer abc123",
    Cookie: "a=b",
    "Set-Cookie": "sid=xyz",
    "X-Api-Key": "k",
    "content-type": "application/json",
  });
  assert.equal(clean.authorization, "<redacted>");
  assert.equal(clean.cookie, "<redacted>");
  assert.equal(clean["set-cookie"], "<redacted>");
  assert.equal(clean["x-api-key"], "<redacted>");
  assert.equal(clean["content-type"], "application/json");
});

test("build declares writesFiles so the executor collects snapshot artifacts", () => {
  const invocation = trafficRecorderDriver.build(
    { urls: ["https://example.edu/a"] },
    { workspaceRoot: "/tmp" },
  );
  assert.equal(invocation.writesFiles, true);
  assert.equal(invocation.requests, 6, "1 url x (5 redirects + 1)");
  assert.throws(() => trafficRecorderDriver.build({}, { workspaceRoot: "/tmp" }), /urls is required/);
});

test("native run records the full redirect chain to a snapshot file with redacted cookies", async () => {
  const { base, close } = await startServer();
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-traffic-"));
  try {
    const result = await trafficRecorderDriver.native!.run({
      args: { urls: [`${base}/a`] },
      engagement: engagementFor(),
      outputDirectory: outDir,
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.status, 200);
    assert.equal(attrs.hopCount, 2);
    assert.equal(attrs.artifactFile, "traffic-0.json");
    assert.match(String(attrs.finalUrl), /\/b$/);

    const snapshotText = await fs.readFile(path.join(outDir, "traffic-0.json"), "utf8");
    const snapshot = JSON.parse(snapshotText) as { hops: Array<{ response: { status: number; headers: Record<string, string>; body: string } }> };
    assert.deepEqual(snapshot.hops.map(h => h.response.status), [302, 200]);
    assert.match(snapshot.hops[1].response.body, /hello/);
    assert.equal(snapshot.hops[0].response.headers["set-cookie"], "<redacted>");
    assert.equal(snapshotText.includes("super-secret-value-123"), false, "cookie value must not appear in the snapshot");
    assert.equal(snapshot.hops[0].response.headers["x-test"], "redirect", "benign headers are preserved");
  } finally {
    close();
    await fs.rm(outDir, { recursive: true, force: true });
  }
});

test("followRedirects=false stops at the first hop; maxRedirects bounds loop chains", async () => {
  const { base, close } = await startServer();
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-traffic2-"));
  try {
    const noFollow = await trafficRecorderDriver.native!.run({
      args: { urls: [`${base}/a`], followRedirects: false },
      engagement: engagementFor(),
      outputDirectory: outDir,
    });
    assert.equal(noFollow.observations[0].attributes.status, 302);
    assert.equal(noFollow.observations[0].attributes.hopCount, 1);

    const loop = await trafficRecorderDriver.native!.run({
      args: { urls: [`${base}/loop`], maxRedirects: 2 },
      engagement: engagementFor(),
      outputDirectory: outDir,
    });
    assert.equal(loop.observations[0].attributes.hopCount, 3);
    assert.match(loop.notes.join("\n"), /redirect chain exceeded 2 hops/);
  } finally {
    close();
    await fs.rm(outDir, { recursive: true, force: true });
  }
});

test("out-of-scope URL is refused before any snapshot", async () => {
  const engagement = createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    allowedHosts: ["example.edu"],
    allowPrivateTargets: true,
    maxTotalRequests: 5000,
  }, NOW);
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-traffic3-"));
  try {
    await assert.rejects(
      () => trafficRecorderDriver.native!.run({
        args: { urls: ["https://other-victim.example/a"] },
        engagement,
        outputDirectory: outDir,
      }),
      /Scope denied/,
    );
  } finally {
    await fs.rm(outDir, { recursive: true, force: true });
  }
});

test("the executor collects the snapshot as a derived artifact", async () => {
  resetBudgetLedgers();
  const { base, close } = await startServer();
  try {
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "web.traffic-record",
      invocationId: "traffic-1",
      arguments: { urls: [`${base}/a`] },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.hopCount, 2);
    assert.equal(
      result.artifacts.some(a => a.path.endsWith("traffic-0.json")),
      true,
      `expected derived snapshot artifact, got ${JSON.stringify(result.artifacts.map(a => a.path))}`,
    );
    const artifact = result.artifacts.find(a => a.path.endsWith("traffic-0.json"))!;
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
  } finally {
    close();
  }
});
