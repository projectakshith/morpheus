import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  jsMiningDriver,
  extractJsEndpoints,
  extractQueryParams,
  extractSourceMaps,
  extractSecretCandidates,
} from "../src/security/providers/nativeJsMining";
import { resolveDriver } from "../src/security/providers/registry";
import type { NativeEgressTransport } from "../src/security/providers/types";

const NOW = new Date();
const FIRST_KEY = "AKIAIOSFODNN7EXAMPLE";

const BUNDLE = `
  fetch("/api/v2/users?role=admin&page=1");
  import("./chunk-abc.js");
  const route = '/dashboard/settings/profile';
  axios.get("https://api.example.edu/internal/export?token=zzz");
  const tpl = \`/api/orders/\` + id;
  const key = "${FIRST_KEY}";
  const cfg = { apiKey: "sk-live-1234567890abcdef" };
  //# sourceMappingURL=app.js.map
`;

const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  allowedHosts: ["example.edu"],
  allowPrivateTargets: true,
  maxTotalRequests: 5000,
}, NOW);

function fakeEgress(text: string): NativeEgressTransport {
  return {
    request: async () => ({
      status: 200,
      text,
      bodySha256: createHash("sha256").update(text).digest("hex"),
      bodyLength: text.length,
      truncated: false,
      headers: { "content-type": "application/javascript" },
    }),
  };
}

test("web.js-mining is registered as a native capability with no binary", () => {
  const entry = resolveDriver("web.js-mining");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-js-mining");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
  assert.equal(entry!.family, "native");
});

test("extractJsEndpoints keeps routes, drops static assets, reduces absolute URLs to paths", () => {
  const endpoints = extractJsEndpoints(BUNDLE);
  assert.deepEqual(endpoints, [
    "/api/v2/users?role=admin&page=1",
    "/dashboard/settings/profile",
    "/internal/export?token=zzz",
    "/api/orders/",
  ]);
});

test("extractQueryParams collects parameter names across endpoints", () => {
  assert.deepEqual(
    extractQueryParams(extractJsEndpoints(BUNDLE)),
    ["page", "role", "token"],
  );
});

test("extractSourceMaps finds bundle source-map references", () => {
  assert.deepEqual(extractSourceMaps(BUNDLE), ["app.js.map"]);
});

test("extractSecretCandidates fingerprints values and never returns raw material", () => {
  const candidates = extractSecretCandidates(BUNDLE);
  const aws = candidates.find(c => c.kind === "aws-access-key-id");
  assert.ok(aws);
  assert.equal(aws!.valueFingerprint, createHash("sha256").update(FIRST_KEY).digest("hex"));
  assert.equal(candidates.some(c => c.kind === "assigned-secret"), true);
  const serialized = JSON.stringify(candidates);
  assert.equal(serialized.includes(FIRST_KEY), false);
  assert.equal(serialized.includes("sk-live-1234567890abcdef"), false);
});

test("build validates the url list before any request", () => {
  assert.throws(() => jsMiningDriver.build({}, { workspaceRoot: "/tmp" }), /urls is required/);
  assert.throws(
    () => jsMiningDriver.build({ urls: Array(11).fill("https://example.edu/a.js") }, { workspaceRoot: "/tmp" }),
    /at most 10/,
  );
  assert.throws(
    () => jsMiningDriver.build({ urls: ["https://user:pass@example.edu/a.js"] }, { workspaceRoot: "/tmp" }),
    /must not embed credentials/,
  );
  const invocation = jsMiningDriver.build({ urls: ["https://example.edu/app.js"] }, { workspaceRoot: "/tmp" });
  assert.equal(invocation.requests, 1);
  assert.deepEqual(invocation.targets, ["https://example.edu/app.js"]);
});

test("native run mines a bundle fetched through the bound egress transport", async () => {
  const result = await jsMiningDriver.native!.run({
    args: { urls: ["https://example.edu/app.js"] },
    engagement,
    outputDirectory: "/tmp",
    egress: fakeEgress(BUNDLE),
  });
  const observation = result.observations[0];
  assert.equal(observation.kind, "js_bundle");
  assert.equal(observation.attributes.endpointCount, 4);
  assert.deepEqual(observation.attributes.queryParams, ["page", "role", "token"]);
  assert.deepEqual(observation.attributes.sourceMaps, ["app.js.map"]);
  assert.equal((observation.attributes.secretCandidates as unknown[]).length >= 2, true);
  assert.equal(JSON.stringify(result).includes(FIRST_KEY), false);
});

test("native run refuses an out-of-scope bundle URL before fetching", async () => {
  await assert.rejects(
    () => jsMiningDriver.native!.run({
      args: { urls: ["https://other-victim.example/app.js"] },
      engagement,
      outputDirectory: "/tmp",
      egress: fakeEgress(BUNDLE),
    }),
    /Scope denied/,
  );
});

test("the executor runs web.js-mining end to end against a local bundle server", async () => {
  resetBudgetLedgers();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/javascript" });
    res.end(BUNDLE);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const localEngagement = createEngagement({
      target: "127.0.0.1",
      authorizedBy: "ENG-1",
      maxTotalRequests: 5000,
      allowedHosts: ["127.0.0.1"],
      allowPrivateTargets: true,
      permittedEffects: ["read-only", "external"],
    }, NOW);
    const evidence: unknown[] = [];
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => localEngagement,
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, payload, invocationId) => {
        evidence.push(payload);
        return `/tmp/${invocationId}.json`;
      },
    };
    const result = await executeReconCapability({
      capability: "web.js-mining",
      invocationId: "jsmine-1",
      arguments: { urls: [`http://127.0.0.1:${port}/app.js`] },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.attributes.endpointCount, 4);
    assert.equal(JSON.stringify(evidence).includes(FIRST_KEY), false, "raw candidate material must not reach evidence");
  } finally {
    server.close();
  }
});
