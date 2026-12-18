import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  paramMiningDriver,
  extractFormFields,
} from "../src/security/providers/nativeParamMining";
import { resolveDriver } from "../src/security/providers/registry";
import type { NativeEgressTransport } from "../src/security/providers/types";

const NOW = new Date();

const PAGE = `
<html><body>
  <a href="/account/orders?status=open&page=2">orders</a>
  <form action="/search" method="GET">
    <input type="text" name="q">
    <input type="hidden" name="tenant_id" value="1">
    <select name="sort"><option value="asc">asc</option></select>
    <textarea name="notes"></textarea>
    <input type="submit" value="Go">
  </form>
  <script src="/static/app.js"></script>
  <a href="https://example.edu/api/v1/profile?expand=roles">profile</a>
</body></html>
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
      headers: { "content-type": "text/html" },
    }),
  };
}

test("web.param-mining is registered as a native capability with no binary", () => {
  const entry = resolveDriver("web.param-mining");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-param-mining");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("extractFormFields collects input/select/textarea names, sorted and deduped", () => {
  assert.deepEqual(extractFormFields(PAGE), ["notes", "q", "sort", "tenant_id"]);
  assert.deepEqual(extractFormFields('<input name="q"><input name="q">'), ["q"]);
});

test("build validates the url list", () => {
  assert.throws(() => paramMiningDriver.build({}, { workspaceRoot: "/tmp" }), /urls is required/);
  assert.throws(
    () => paramMiningDriver.build({ urls: ["https://user:pass@example.edu/"] }, { workspaceRoot: "/tmp" }),
    /must not embed credentials/,
  );
});

test("native run mines endpoints, query params, and form fields through the bound transport", async () => {
  const result = await paramMiningDriver.native!.run({
    args: { urls: ["https://example.edu/search"] },
    engagement,
    outputDirectory: "/tmp",
    egress: fakeEgress(PAGE),
  });
  const obs = result.observations[0];
  assert.equal(obs.kind, "web_page_params");
  assert.deepEqual(obs.attributes.formFields, ["notes", "q", "sort", "tenant_id"]);
  assert.deepEqual(obs.attributes.queryParams, ["expand", "page", "status"]);
  assert.equal(obs.attributes.endpoints.includes("/account/orders?status=open&page=2"), true);
  assert.equal(obs.attributes.endpoints.includes("/static/app.js"), false, "static assets are filtered");
});

test("native run refuses an out-of-scope page URL before fetching", async () => {
  await assert.rejects(
    () => paramMiningDriver.native!.run({
      args: { urls: ["https://other-victim.example/search"] },
      engagement,
      outputDirectory: "/tmp",
      egress: fakeEgress(PAGE),
    }),
    /Scope denied/,
  );
});

test("the executor runs web.param-mining end to end against a local page server", async () => {
  resetBudgetLedgers();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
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
      capability: "web.param-mining",
      invocationId: "parammine-1",
      arguments: { urls: [`http://127.0.0.1:${port}/search`] },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.deepEqual(result.observations[0]?.attributes.formFields, ["notes", "q", "sort", "tenant_id"]);
  } finally {
    server.close();
  }
});
