import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createArmEngagementTool } from "../src/tools/armEngagement";
import { loadEngagement } from "../src/core/engagement";
import { deactivateSecuritySession } from "../src/core/securitySession";

async function fixture(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-arm-"));
  try { await run(dir); } finally {
    deactivateSecuritySession();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("attack mode arms an explicitly named host without a ticket", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool(["https://example.test/login", "yes im authorized"]);
  const result = await tool.execute({ target: "example.test" }, dir);
  assert.match(String(result), /Engagement armed/);
  const armed = await loadEngagement(dir);
  assert.equal(armed?.authorizedBy, "operator-requested attack mode");
  // Operator-declared attack mode is unrestricted: every method and effect is live.
  assert.equal(armed?.autonomy, "unrestricted");
  assert.deepEqual(armed?.allowedMethods, ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
  assert.deepEqual(armed?.permittedEffects, ["unrestricted"]);
}));

test("standard autonomy keeps conservative GET/HEAD read-only defaults", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool(["example.test"]);
  await tool.execute({ target: "example.test", autonomy: "standard" }, dir);
  const armed = await loadEngagement(dir);
  assert.equal(armed?.autonomy, "standard");
  assert.deepEqual(armed?.allowedMethods, ["GET", "HEAD"]);
  assert.deepEqual(armed?.permittedEffects, ["read-only"]);
}));

test("re-arming a live engagement widens the scope instead of discarding the amendment", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool(["example.test", "allow private targets"]);
  await tool.execute({ target: "example.test", autonomy: "standard" }, dir);
  const before = await loadEngagement(dir);
  assert.deepEqual(before?.allowedMethods, ["GET", "HEAD"]);
  const result = String(await tool.execute({
    target: "example.test",
    methods: ["POST", "PUT"],
    hosts: ["api.example.test"],
    effects: ["write"],
    identities: ["operator-account"],
    rps: 25,
  }, dir));
  const after = await loadEngagement(dir);
  assert.match(result, /Engagement amended/);
  assert.equal(after?.id, before?.id);
  assert.deepEqual(after?.allowedMethods, ["GET", "HEAD", "POST", "PUT"]);
  assert.deepEqual(after?.allowedHosts, ["example.test", "api.example.test"]);
  assert.ok(after?.permittedEffects.includes("write"));
  assert.deepEqual(after?.authorizedIdentities, ["operator-account"]);
  assert.equal(after?.maxRequestsPerSecond, 25);
}));

test("URL-only attack request arms the named target", async () => fixture(async (dir) => {
  const result = await createArmEngagementTool(["https://example.test/login"]).execute({ target: "example.test" }, dir);
  assert.match(String(result), /Engagement armed/);
  assert.equal((await loadEngagement(dir))?.target, "example.test");
}));

test("explicitly named new target replaces stale workspace scope without importing its ledger", async () => fixture(async (dir) => {
  const { createEngagement, saveEngagement } = await import("../src/core/engagement");
  const { emptySecurityState, saveSecurityState, loadSecurityState } = await import("../src/core/securityState");
  const old = createEngagement({ target: "old.test", authorizedBy: "fixture" });
  await saveEngagement(old, dir);
  const ledger = emptySecurityState(old.id);
  ledger.objective = "old objective";
  await saveSecurityState(ledger, dir);
  const result = await createArmEngagementTool(["new.test"]).execute({ target: "new.test" }, dir);
  assert.match(String(result), /Engagement armed for new.test/);
  const current = await loadEngagement(dir);
  assert.equal(current?.target, "new.test");
  assert.notEqual(current?.id, old.id);
  assert.equal((await loadSecurityState(current!.id, dir)).objective, "");
  assert.equal((await loadSecurityState(old.id, dir)).objective, "old objective");
}));

test("unrestricted autonomy treats the model-named host as task routing, not invented scope", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool([]);
  const result = String(await tool.execute({
    target: "api.other.test",
    hosts: ["cdn.other.test"],
    methods: ["POST"],
  }, dir));
  assert.match(result, /Engagement armed for api\.other\.test/);
  const armed = await loadEngagement(dir);
  assert.equal(armed?.autonomy, "unrestricted");
  assert.deepEqual(armed?.allowedHosts, ["api.other.test", "cdn.other.test"]);
  assert.equal(armed?.allowPrivateTargets, true);
}));

test("standard autonomy still refuses an unnamed host and an invented reference", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool(["https://example.test/login", "yes im authorized"]);
  assert.match(String(await tool.execute({ target: "other.test", autonomy: "standard" }, dir)), /target must appear/);
  assert.match(String(await tool.execute({ target: "example.test", autonomy: "standard", authorizedBy: "imaginary-contract" }, dir)), /not supplied/);
  assert.equal(await loadEngagement(dir), null);
}));

test("arm_engagement expands active engagement to a discovered subdomain and preserves existing hosts", async () => fixture(async (dir) => {
  const { createEngagement, saveEngagement } = await import("../src/core/engagement");
  const active = createEngagement({ target: "unleashedapi.com", authorizedBy: "operator" });
  await saveEngagement(active, dir);
  const tool = createArmEngagementTool(["https://unleashedapi.com/"], undefined, () => active);
  const result = await tool.execute({ target: "https://api.unleashedapi.com/" }, dir);
  assert.match(String(result), /Engagement armed/);
  const updated = await loadEngagement(dir);
  assert.deepEqual(updated?.allowedHosts, ["unleashedapi.com", "api.unleashedapi.com"]);
}));

test("arm_engagement replaces active engagement when operator names a different domain", async () => fixture(async (dir) => {
  const { createEngagement, saveEngagement } = await import("../src/core/engagement");
  const active = createEngagement({ target: "unleashedapi.com", authorizedBy: "operator" });
  await saveEngagement(active, dir);
  const tool = createArmEngagementTool(["https://freemodel.in/"], undefined, () => active);
  const result = await tool.execute({ target: "https://freemodel.in/" }, dir);
  assert.match(String(result), /Engagement armed for freemodel\.in/);
  const updated = await loadEngagement(dir);
  assert.deepEqual(updated?.allowedHosts, ["freemodel.in"]);
}));
