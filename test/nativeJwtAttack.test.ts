import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import { jwtAttackDriver, forgeJwtVariants } from "../src/security/providers/nativeJwtAttack";
import { resolveDriver } from "../src/security/providers/registry";

const NOW = new Date();

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

const ORIGINAL_TOKEN = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u1", role: "user" })}.goodsig`;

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

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<string, unknown>;
}

/** Vulnerable server: accepts alg=none and any goodsig-signed token. */
async function startVulnerableServer(): Promise<{ baseUrl: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = auth.replace(/^Bearer\s+/i, "");
    const [h = "", p = "", s = ""] = token.split(".");
    let header: Record<string, unknown> = {};
    let claims: Record<string, unknown> = {};
    try { header = decodeSegment(h); } catch { header = {}; }
    try { claims = decodeSegment(p); } catch { claims = {}; }
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (header.alg === "none") return reply(200, { role: claims.role ?? "admin", via: "none" });
    if (s === "goodsig") return reply(200, { role: claims.role, via: "signature" });
    return reply(401, { error: "invalid token" });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/me`, close: () => server.close() };
}

/** Hardened server: only the exact original token is accepted. */
async function startHardenedServer(): Promise<{ baseUrl: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    const ok = req.headers.authorization === `Bearer ${ORIGINAL_TOKEN}`;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify(ok ? { role: "user" } : { error: "invalid token" }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { baseUrl: `http://127.0.0.1:${port}/me`, close: () => server.close() };
}

test("auth.jwt-attack is registered as a native capability with no binary", () => {
  const entry = resolveDriver("auth.jwt-attack");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "native-jwt-attack");
  assert.equal(entry!.driver.native !== undefined, true);
  assert.equal(entry!.requirement.executables.length, 0);
});

test("forgeJwtVariants builds none-alg and claim-escalated forgeries", () => {
  const forged = forgeJwtVariants(ORIGINAL_TOKEN);
  const noneHeader = decodeSegment(forged.noneAlg.split(".")[0]);
  assert.equal(noneHeader.alg, "none");
  assert.equal(forged.noneAlg.endsWith("."), true, "empty signature segment");
  const tamperedClaims = decodeSegment(forged.tamperedClaims.split(".")[1]);
  assert.equal(tamperedClaims.role, "admin");
  assert.equal(forged.tamperedClaims.split(".")[2], "goodsig", "original signature retained");
  assert.deepEqual(forged.elevatedClaims, ["role"]);
});

test("build rejects malformed tokens before any request", () => {
  assert.throws(
    () => jwtAttackDriver.build({ url: "https://example.edu/me", token: "not-a-jwt" }, { workspaceRoot: "/tmp" }),
    /compact three-part JWT/,
  );
  assert.equal(
    jwtAttackDriver.build({ url: "https://example.edu/me", token: ORIGINAL_TOKEN }, { workspaceRoot: "/tmp" }).requests,
    4,
  );
});

test("alg-none and tampered-claims are supported against the vulnerable server, with no raw tokens persisted", async () => {
  const { baseUrl, close } = await startVulnerableServer();
  try {
    const result = await jwtAttackDriver.native!.run({
      args: { url: baseUrl, token: ORIGINAL_TOKEN },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    assert.equal(result.observations.length, 2);
    const byLabel = new Map(result.observations.map(o => [o.attributes.label as string, o.attributes]));
    assert.equal(byLabel.get("alg-none")?.verdict, "supported");
    assert.equal(byLabel.get("alg-none")?.status, 200);
    assert.equal(byLabel.get("tampered-claims")?.verdict, "supported");
    assert.deepEqual(byLabel.get("tampered-claims")?.elevatedClaims, ["role"]);
    assert.equal(byLabel.get("alg-none")?.garbageRejected, true);
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(ORIGINAL_TOKEN), false);
    assert.equal(serialized.includes("goodsig"), false);
  } finally {
    close();
  }
});

test("both forgeries are contradicted against the hardened server", async () => {
  const { baseUrl, close } = await startHardenedServer();
  try {
    const result = await jwtAttackDriver.native!.run({
      args: { url: baseUrl, token: ORIGINAL_TOKEN },
      engagement: engagementFor(),
      outputDirectory: "/tmp",
    });
    for (const obs of result.observations) {
      assert.equal(obs.attributes.verdict, "contradicted", String(obs.attributes.label));
      assert.equal(obs.attributes.accepted, false, String(obs.attributes.label));
      assert.equal(obs.attributes.baselineStatus, 200);
      assert.equal(obs.attributes.garbageControlStatus, 401);
    }
  } finally {
    close();
  }
});

test("the executor runs auth.jwt-attack end to end without persisting raw tokens to evidence", async () => {
  resetBudgetLedgers();
  const { baseUrl, close } = await startVulnerableServer();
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
      capability: "auth.jwt-attack",
      invocationId: "jwtattack-1",
      arguments: { url: baseUrl, token: ORIGINAL_TOKEN },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations.some(o => o.attributes.verdict === "supported"), true);
    assert.equal(JSON.stringify(evidence).includes(ORIGINAL_TOKEN), false);
  } finally {
    close();
  }
});
