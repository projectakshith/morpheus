import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { specImportDriver, parseOpenApi } from "../src/security/providers/nativeSpecImport";
import { resolveDriver } from "../src/security/providers/registry";
import type { NativeEgressTransport } from "../src/security/providers/types";

const NOW = new Date();

const SPEC = {
  openapi: "3.0.3",
  info: { title: "Example API", version: "1.4.0" },
  security: [{ bearerAuth: [] }],
  paths: {
    "/users/{id}": {
      parameters: [{ name: "id", in: "path", required: true }],
      get: {
        operationId: "getUser",
        parameters: [{ name: "expand", in: "query" }],
        responses: { "200": { description: "ok" } },
      },
      delete: {
        operationId: "deleteUser",
        deprecated: true,
        responses: { "204": { description: "gone" } },
      },
    },
    "/public/health": {
      get: {
        operationId: "health",
        security: [],
        responses: { "200": { description: "ok" } },
      },
    },
    "/search": {
      post: {
        operationId: "search",
        parameters: [{ $ref: "#/components/parameters/Q" }],
        responses: { "200": { description: "ok" } },
      },
    },
  },
};
const SPEC_TEXT = JSON.stringify(SPEC);

function engagementFor() {
  return createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    allowedHosts: ["example.edu"],
    allowPrivateTargets: true,
    maxTotalRequests: 5000,
    permittedEffects: ["read-only", "external"],
  }, NOW);
}

test("api.spec-import is registered as a native capability with no binary", () => {
  const entry = resolveDriver("api.spec-import");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-spec-import");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("parseOpenApi inventories operations with merged path params, security, and deprecation", () => {
  const parsed = parseOpenApi(SPEC_TEXT);
  assert.ok(parsed);
  assert.equal(parsed!.title, "Example API");
  assert.equal(parsed!.version, "1.4.0");
  assert.equal(parsed!.operations.length, 4);
  const getUser = parsed!.operations.find(o => o.operationId === "getUser");
  assert.deepEqual(getUser?.parameters, [
    { name: "id", in: "path" },
    { name: "expand", in: "query" },
  ]);
  assert.equal(getUser?.hasSecurity, true, "global security applies");
  const del = parsed!.operations.find(o => o.operationId === "deleteUser");
  assert.equal(del?.deprecated, true);
  assert.equal(del?.method, "DELETE");
  const search = parsed!.operations.find(o => o.operationId === "search");
  assert.deepEqual(search?.parameters, [{ name: "Q", in: "ref" }]);
});

test("parseOpenApi returns null for non-JSON and non-OpenAPI documents", () => {
  assert.equal(parseOpenApi("not json"), null);
  assert.equal(parseOpenApi(JSON.stringify({ hello: "world" })), null);
  assert.equal(parseOpenApi(JSON.stringify({ paths: [] })), null);
});

test("build requires exactly one source and keeps paths inside the workspace", () => {
  const ctx = { workspaceRoot: "/tmp/ws" };
  assert.throws(() => specImportDriver.build({}, ctx), /Either url or path is required/);
  assert.throws(
    () => specImportDriver.build({ url: "https://example.edu/openapi.json", path: "specs/api.json" }, ctx),
    /exactly one/,
  );
  assert.throws(() => specImportDriver.build({ path: "../outside.json" }, ctx), /inside the engagement workspace/);
  assert.equal(specImportDriver.build({ path: "specs/api.json" }, ctx).requests, 0);
  assert.equal(specImportDriver.build({ url: "https://example.edu/openapi.json" }, ctx).requests, 1);
});

test("native run parses a local spec file inside the workspace", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-specimport-"));
  try {
    await fs.mkdir(path.join(base, "specs"), { recursive: true });
    await fs.writeFile(path.join(base, "specs/openapi.json"), SPEC_TEXT);
    const result = await specImportDriver.native!.run({
      args: { path: "specs/openapi.json" },
      engagement: engagementFor(),
      outputDirectory: path.join(base, "out"),
      workspaceRoot: base,
    });
    assert.equal(result.observations.length, 4);
    assert.equal(result.observations.every(o => o.kind === "api_operation"), true);
    assert.match(result.notes[0], /Example API.*4 operation\(s\) inventoried/);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("native run fetches a spec URL through the bound transport and_scope-checks it", async () => {
  const transport: NativeEgressTransport = {
    request: async () => ({ status: 200, text: SPEC_TEXT, bodySha256: "0".repeat(64), bodyLength: SPEC_TEXT.length, truncated: false, headers: {} }),
  };
  const ok = await specImportDriver.native!.run({
    args: { url: "https://example.edu/openapi.json" },
    engagement: engagementFor(),
    outputDirectory: "/tmp",
    egress: transport,
  });
  assert.equal(ok.observations.length, 4);

  await assert.rejects(
    () => specImportDriver.native!.run({
      args: { url: "https://other-victim.example/openapi.json" },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
      egress: transport,
    }),
    /Scope denied/,
  );
});

test("native run rejects a non-OpenAPI document with a clear error", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-specimport-bad-"));
  try {
    await fs.writeFile(path.join(base, "api.json"), JSON.stringify({ not: "a spec" }));
    await assert.rejects(
      () => specImportDriver.native!.run({
        args: { path: "api.json" },
        engagement: engagementFor(),
        outputDirectory: path.join(base, "out"),
        workspaceRoot: base,
      }),
      /not a parseable OpenAPI/,
    );
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test("the executor runs api.spec-import end to end for a local file", async () => {
  resetBudgetLedgers();
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".morpheus-spec-test-"));
  try {
    await fs.writeFile(path.join(dir, "openapi.json"), SPEC_TEXT);
    const relative = path.relative(process.cwd(), path.join(dir, "openapi.json"));
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "api.spec-import",
      invocationId: "spec-1",
      arguments: { path: relative },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.length, 4);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("the executor runs api.spec-import end to end for a URL served locally", async () => {
  resetBudgetLedgers();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(SPEC_TEXT);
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
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => localEngagement,
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "api.spec-import",
      invocationId: "spec-2",
      arguments: { url: `http://127.0.0.1:${port}/openapi.json` },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.length, 4);
  } finally {
    server.close();
  }
});
