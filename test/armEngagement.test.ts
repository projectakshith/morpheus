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
  assert.equal((await loadEngagement(dir))?.authorizedBy, "operator-requested attack mode");
  assert.deepEqual((await loadEngagement(dir))?.allowedMethods, ["GET", "HEAD"]);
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

test("an unauthorized host or invented reference cannot be saved", async () => fixture(async (dir) => {
  const tool = createArmEngagementTool(["https://example.test/login", "yes im authorized"]);
  assert.match(String(await tool.execute({ target: "other.test" }, dir)), /target must appear/);
  assert.match(String(await tool.execute({ target: "example.test", authorizedBy: "imaginary-contract" }, dir)), /not supplied/);
  assert.equal(await loadEngagement(dir), null);
}));
