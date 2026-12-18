import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { ssrfProbeDriver } from "../src/security/providers/nativeSsrfProbe";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();
const MARKER = "ami-lab-marker-value";

function engagementFor(host = "127.0.0.1") {
  return createEngagement({
    target: host,
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: [host],
    allowPrivateTargets: true,
    permittedEffects: ["read-only", "external"],
  }, NOW);
}

interface Servers {
  targetUrl: string;
  internalSecretUrl: string;
  close: () => void;
}

/**
 * Target simulates a URL-preview SSRF: it fetches the u parameter server-side
 * and echoes the body. The metadata address is special-cased (no real
 * link-local traffic in tests); loopback lab URLs are fetched for real.
 */
async function startServers(): Promise<Servers> {
  const internal = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`internal-secret:${MARKER}`);
  });
  await new Promise<void>(resolve => internal.listen(0, "127.0.0.1", resolve));
  const internalPort = (internal.address() as { port: number }).port;

  const target = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const u = url.searchParams.get("u") ?? "";
    const reply = (body: string) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(body);
    };
    if (u.includes("169.254.169.254")) {
      reply(`metadata:${MARKER}`);
    } else if (u.startsWith("http://127.0.0.1:")) {
      fetch(u)
        .then(r => r.text())
        .then(reply)
        .catch(() => reply("fetch failed"));
    } else {
      reply("preview unavailable");
    }
  });
  await new Promise<void>(resolve => target.listen(0, "127.0.0.1", resolve));
  const targetPort = (target.address() as { port: number }).port;

  return {
    targetUrl: `http://127.0.0.1:${targetPort}/fetch`,
    internalSecretUrl: `http://127.0.0.1:${internalPort}/secret`,
    close: () => {
      target.close();
      internal.close();
    },
  };
}

async function startHardenedTarget(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>static page, no fetching</html>");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/fetch`, close: () => server.close() };
}

test("ssrf.probe is registered as a native capability with no binary", () => {
  const entry = resolveDriver("ssrf.probe");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-ssrf-probe");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("build validates url, param, internalUrl, and marker", () => {
  const ctx = { workspaceRoot: "/tmp" };
  const base = { url: "https://example.edu/fetch", param: "u", internalUrl: "http://169.254.169.254/latest/meta-data/", expectedMarker: MARKER };
  assert.equal(ssrfProbeDriver.build(base, ctx).requests, 2);
  assert.throws(() => ssrfProbeDriver.build({ ...base, internalUrl: "not a url" }, ctx), /valid absolute/);
  assert.throws(() => ssrfProbeDriver.build({ ...base, param: "u&x=1" }, ctx), /plain parameter name/);
  assert.throws(() => ssrfProbeDriver.build({ ...base, expectedMarker: "" }, ctx), /expectedMarker is required/);
});

test("loopback lab SSRF: server echoes internal marker only for the probe", async () => {
  const { targetUrl, internalSecretUrl, close } = await startServers();
  try {
    const result = await ssrfProbeDriver.native!.run({
      args: { url: targetUrl, param: "u", internalUrl: internalSecretUrl, expectedMarker: MARKER },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const attrs = result.observations[0].attributes;
    assert.equal(attrs.verdict, "supported");
    assert.equal(attrs.markerInProbe, true);
    assert.equal(attrs.markerInControl, false);
    assert.equal(JSON.stringify(result).includes(MARKER), false, "marker value itself is never persisted");
  } finally {
    close();
  }
});

test("cloud metadata shape: marker via simulated metadata response", async () => {
  const { targetUrl, close } = await startServers();
  try {
    const result = await ssrfProbeDriver.native!.run({
      args: {
        url: targetUrl,
        param: "u",
        internalUrl: "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
        expectedMarker: MARKER,
      },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "supported");
    assert.equal(result.observations[0].attributes.internalUrlHost, "169.254.169.254");
  } finally {
    close();
  }
});

test("hardened endpoint: contradicted for both internal shapes", async () => {
  const { url, close } = await startHardenedTarget();
  try {
    for (const internalUrl of ["http://169.254.169.254/latest/meta-data/", "http://127.0.0.1:2379/version"]) {
      const result = await ssrfProbeDriver.native!.run({
        args: { url, param: "u", internalUrl, expectedMarker: MARKER },
        engagement: engagementFor(),
        outputDirectory: "/tmp",
      });
      assert.equal(result.observations[0].attributes.verdict, "contradicted", internalUrl);
      assert.equal(result.observations[0].attributes.markerInProbe, false, internalUrl);
    }
  } finally {
    close();
  }
});

test("marker present in control too cancels support (generic echo, not SSRF proof)", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`always ${MARKER}`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const result = await ssrfProbeDriver.native!.run({
      args: { url: `http://127.0.0.1:${port}/fetch`, param: "u", internalUrl: "http://127.0.0.1:2379/version", expectedMarker: MARKER },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations[0].attributes.verdict, "contradicted");
    assert.equal(result.observations[0].attributes.markerInControl, true);
  } finally {
    server.close();
  }
});

test("the executor runs ssrf.probe end to end", async () => {
  resetBudgetLedgers();
  const { targetUrl, internalSecretUrl, close } = await startServers();
  try {
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "ssrf.probe",
      invocationId: "ssrf-1",
      arguments: { url: targetUrl, param: "u", internalUrl: internalSecretUrl, expectedMarker: MARKER },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.verdict, "supported");
  } finally {
    close();
  }
});
