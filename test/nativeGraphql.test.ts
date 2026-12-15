import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  graphqlProbeDriver,
  summarizeGraphqlResponse,
} from "../src/security/providers/nativeGraphql";
import { resolveDriver } from "../src/security/providers/registry";
import type { NativeEgressRequest, NativeEgressTransport } from "../src/security/providers/types";

const NOW = new Date();

const SCHEMA_BODY = JSON.stringify({
  data: {
    __schema: {
      queryType: { name: "Query" },
      mutationType: { name: "Mutation" },
      types: [
        { name: "Query", kind: "OBJECT" },
        { name: "User", kind: "OBJECT" },
        { name: "String", kind: "SCALAR" },
      ],
    },
  },
});

const engagement = createEngagement({
  target: "example.edu",
  authorizedBy: "ENG-1",
  allowedHosts: ["example.edu"],
  allowedMethods: ["GET", "POST"],
  allowPrivateTargets: true,
  maxTotalRequests: 5000,
}, NOW);

function recordingEgress(responder: (body: string) => string): { transport: NativeEgressTransport; requests: NativeEgressRequest[] } {
  const requests: NativeEgressRequest[] = [];
  return {
    requests,
    transport: {
      request: async input => {
        requests.push(input);
        const text = responder(input.body ?? "");
        return {
          status: 200,
          text,
          bodySha256: createHash("sha256").update(text).digest("hex"),
          bodyLength: text.length,
          truncated: false,
          headers: { "content-type": "application/json" },
        };
      },
    },
  };
}

test("api.graphql is registered as a native capability with no binary", () => {
  const entry = resolveDriver("api.graphql");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-graphql-probe");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
  assert.equal(entry!.family, "native");
});

test("summarizeGraphqlResponse extracts roots and a capped type inventory", () => {
  const summary = summarizeGraphqlResponse(SCHEMA_BODY);
  assert.equal(summary.introspectionEnabled, true);
  assert.equal(summary.queryType, "Query");
  assert.equal(summary.mutationType, "Mutation");
  assert.equal(summary.typeCount, 3);
  assert.deepEqual(summary.types[1], { name: "User", kind: "OBJECT" });
});

test("summarizeGraphqlResponse reports disabled introspection with errors, and non-JSON bodies", () => {
  const disabled = summarizeGraphqlResponse(JSON.stringify({ errors: [{ message: "introspection is disabled" }] }));
  assert.equal(disabled.introspectionEnabled, false);
  assert.deepEqual(disabled.errors, ["introspection is disabled"]);
  const plain = summarizeGraphqlResponse("<html>not graphql</html>");
  assert.equal(plain.introspectionEnabled, false);
  assert.deepEqual(plain.errors, ["response was not JSON"]);
});

test("build validates url and counts the batching probe", () => {
  assert.throws(() => graphqlProbeDriver.build({}, { workspaceRoot: "/tmp" }), /url is required/);
  assert.throws(
    () => graphqlProbeDriver.build({ url: "https://user:pass@example.edu/graphql" }, { workspaceRoot: "/tmp" }),
    /must not embed credentials/,
  );
  assert.equal(graphqlProbeDriver.build({ url: "https://example.edu/graphql" }, { workspaceRoot: "/tmp" }).requests, 1);
  assert.equal(graphqlProbeDriver.build({ url: "https://example.edu/graphql", probeBatching: true }, { workspaceRoot: "/tmp" }).requests, 2);
  assert.equal(graphqlProbeDriver.requestCeiling({ probeBatching: true }), 2);
});

test("native run POSTs introspection through the bound transport and records the summary", async () => {
  const { transport, requests } = recordingEgress(() => SCHEMA_BODY);
  const result = await graphqlProbeDriver.native!.run({
    args: { url: "https://example.edu/graphql" },
    engagement,
    outputDirectory: "/tmp",
    egress: transport,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.ok((requests[0].body ?? "").includes("__schema"));
  const obs = result.observations[0];
  assert.equal(obs.kind, "graphql_introspection");
  assert.equal(obs.attributes.introspectionEnabled, true);
  assert.equal(obs.attributes.queryType, "Query");
  assert.equal(obs.attributes.typeCount, 3);
});

test("batching probe reports array acceptance", async () => {
  const { transport } = recordingEgress(body => body.startsWith("[") ? '[{"data":{"__typename":"Query"}},{"data":{"__typename":"Query"}}]' : SCHEMA_BODY);
  const result = await graphqlProbeDriver.native!.run({
    args: { url: "https://example.edu/graphql", probeBatching: true },
    engagement,
    outputDirectory: "/tmp",
    egress: transport,
  });
  assert.equal(result.observations.length, 2);
  assert.equal(result.observations[1].kind, "graphql_batching");
  assert.equal(result.observations[1].attributes.batchingAccepted, true);
});

test("native run refuses an out-of-scope endpoint before sending", async () => {
  const { transport, requests } = recordingEgress(() => SCHEMA_BODY);
  await assert.rejects(
    () => graphqlProbeDriver.native!.run({
      args: { url: "https://other-victim.example/graphql" },
      engagement,
      outputDirectory: "/tmp",
      egress: transport,
    }),
    /Scope denied/,
  );
  assert.equal(requests.length, 0);
});

test("the executor runs api.graphql end to end against a local GraphQL server", async () => {
  resetBudgetLedgers();
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body.startsWith("[") ? '[{"data":{"__typename":"Query"}}]' : SCHEMA_BODY);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const localEngagement = createEngagement({
      target: "127.0.0.1",
      authorizedBy: "ENG-1",
      maxTotalRequests: 5000,
      allowedHosts: ["127.0.0.1"],
      allowedMethods: ["GET", "POST"],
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
      capability: "api.graphql",
      invocationId: "gql-1",
      arguments: { url: `http://127.0.0.1:${port}/graphql`, probeBatching: true },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.length, 2);
    assert.equal(result.observations[0]?.attributes.introspectionEnabled, true);
    assert.equal(result.observations[0]?.attributes.typeCount, 3);
    assert.equal(result.observations[1]?.attributes.batchingAccepted, true);
  } finally {
    server.close();
  }
});
