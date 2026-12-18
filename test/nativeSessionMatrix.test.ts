import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { sessionMatrixDriver } from "../src/security/providers/nativeSessionMatrix";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();
const ALICE_TOKEN = "tok-alice-secret-111";
const BOB_TOKEN = "tok-bob-secret-222";
const OWNERS = { inv1: "alice", inv2: "bob" } as const;

function engagementFor() {
  return createEngagement({
    target: "127.0.0.1",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["127.0.0.1"],
    allowPrivateTargets: true,
    permittedEffects: ["read-only", "external", "authenticate"],
  }, NOW);
}

function identityFrom(req: http.IncomingMessage): string | null {
  const auth = req.headers.authorization ?? "";
  if (auth === `Bearer ${ALICE_TOKEN}`) return "alice";
  if (auth === `Bearer ${BOB_TOKEN}`) return "bob";
  return null;
}

async function startInvoiceServer(vulnerable: boolean): Promise<{ template: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const match = /^\/api\/invoices\/([^/]+)$/.exec(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    const identity = identityFrom(req);
    if (!match || !identity) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthenticated" }));
      return;
    }
    const objectId = decodeURIComponent(match[1]);
    const owner = (OWNERS as Record<string, string>)[objectId];
    if (!vulnerable && owner && owner !== identity) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "forbidden" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ invoice: objectId, owner, total: 4242 }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { template: `http://127.0.0.1:${port}/api/invoices/{id}`, close: () => server.close() };
}

function matrixArgs(template: string, withOwners = true) {
  return {
    urlTemplate: template,
    identities: [
      { label: "alice", token: ALICE_TOKEN },
      { label: "bob", token: BOB_TOKEN },
    ],
    objectIds: ["inv1", "inv2"],
    ...(withOwners ? { owners: { ...OWNERS } } : {}),
  };
}

test("auth.session-matrix is registered as a native capability with no binary", () => {
  const entry = resolveDriver("auth.session-matrix");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-session-matrix");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("build validates template, identities, objects, and owners", () => {
  const ctx = { workspaceRoot: "/tmp" };
  const good = matrixArgs("https://example.edu/api/invoices/{id}");
  assert.equal(sessionMatrixDriver.build(good, ctx).requests, 4);
  assert.throws(() => sessionMatrixDriver.build({ ...good, urlTemplate: "https://example.edu/api/invoices" }, ctx), /must contain the literal \{id\}/);
  assert.throws(() => sessionMatrixDriver.build({ ...good, identities: [good.identities[0]] }, ctx), /2-6/);
  assert.throws(
    () => sessionMatrixDriver.build({ ...good, identities: [good.identities[0], good.identities[0]] }, ctx),
    /duplicate identity label/,
  );
  assert.throws(() => sessionMatrixDriver.build({ ...good, owners: { inv1: "mallory" } }, ctx), /one of the identity labels/);
  assert.throws(() => sessionMatrixDriver.build({ ...good, objectIds: [] }, ctx), /1-20/);
});

test("vulnerable server: both cross-identity reads are supported BOLA, tokens and bodies never persisted", async () => {
  const { template, close } = await startInvoiceServer(true);
  try {
    const result = await sessionMatrixDriver.native!.run({
      args: matrixArgs(template),
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    const cross = result.observations.filter(o => o.kind === "authz_cross_access");
    assert.equal(cross.length, 2);
    const pairs = cross.map(o => `${o.attributes.identity}->${o.attributes.objectId}`).sort();
    assert.deepEqual(pairs, ["alice->inv2", "bob->inv1"]);
    for (const obs of cross) {
      assert.equal(obs.attributes.verdict, "supported");
      assert.equal(obs.attributes.sameBodyAsOwner, true);
    }
    const summary = result.observations.find(o => o.kind === "authz_matrix");
    assert.equal(summary?.attributes.crossAccessCount, 2);
    assert.equal((summary?.attributes.cells as unknown[]).length, 4);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(ALICE_TOKEN), false);
    assert.equal(serialized.includes(BOB_TOKEN), false);
    assert.equal(serialized.includes("4242"), false, "response bodies are hashed, never persisted");
  } finally {
    close();
  }
});

test("hardened server: owner reads succeed, cross reads are 403, zero supported", async () => {
  const { template, close } = await startInvoiceServer(false);
  try {
    const result = await sessionMatrixDriver.native!.run({
      args: matrixArgs(template),
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations.filter(o => o.kind === "authz_cross_access").length, 0);
    const summary = result.observations.find(o => o.kind === "authz_matrix");
    assert.equal(summary?.attributes.crossAccessCount, 0);
    const cells = summary?.attributes.cells as Array<{ identity: string; objectId: string; status: number }>;
    assert.equal(cells.find(c => c.identity === "alice" && c.objectId === "inv1")?.status, 200);
    assert.equal(cells.find(c => c.identity === "alice" && c.objectId === "inv2")?.status, 403);
  } finally {
    close();
  }
});

test("without owners, no BOLA verdicts are claimed even on the vulnerable server", async () => {
  const { template, close } = await startInvoiceServer(true);
  try {
    const result = await sessionMatrixDriver.native!.run({
      args: matrixArgs(template, false),
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations.filter(o => o.kind === "authz_cross_access").length, 0);
    assert.match(result.notes.join("\n"), /no owners supplied/);
    const summary = result.observations.find(o => o.kind === "authz_matrix");
    assert.equal(summary?.attributes.ownersKnown, 0);
    assert.equal((summary?.attributes.cells as Array<{ accepted: boolean }>).every(c => c.accepted), true);
  } finally {
    close();
  }
});

test("the executor runs auth.session-matrix end to end without persisting tokens", async () => {
  resetBudgetLedgers();
  const { template, close } = await startInvoiceServer(true);
  try {
    const evidence: unknown[] = [];
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagementFor(),
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, payload, invocationId) => {
        evidence.push(payload);
        return `/tmp/${invocationId}.json`;
      },
    };
    const result = await executeReconCapability({
      capability: "auth.session-matrix",
      invocationId: "matrix-1",
      arguments: matrixArgs(template),
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.filter(o => o.kind === "authz_cross_access").length, 2);
    assert.equal(JSON.stringify(evidence).includes(ALICE_TOKEN), false);
    assert.equal(JSON.stringify(evidence).includes(BOB_TOKEN), false);
  } finally {
    close();
  }
});
