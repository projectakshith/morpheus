import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appendCampaignEvent, campaignLogPath, normalizeCampaignEvent, readCampaignLog } from "../src/security/campaign/log";
import { deriveCheckpoints, formatCheckpointLine, formatCheckpointTimeline } from "../src/security/campaign/checkpoints";
import { STAGES, stageAllowsTool, stageToolList, nextStage, stageIndex } from "../src/security/campaign/stages";
import { STAGE_IDS } from "../src/security/campaign/types";
import { redactSecrets, sanitizeData, sanitizeText } from "../src/security/campaign/sanitize";

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-campaign-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("campaign stages are ordered, unique, and cover every stage id", () => {
  assert.equal(STAGES.length, STAGE_IDS.length);
  assert.deepEqual(STAGES.map((stage) => stage.id), [...STAGE_IDS]);
  STAGES.forEach((stage, index) => {
    assert.equal(stage.index, index);
    assert.ok(stage.name.length > 0);
    assert.ok(stage.goal.length > 0);
    assert.ok(stage.checklist.length > 0);
    assert.ok(stage.checklist.every((item) => item.id && item.label));
  });
  assert.equal(nextStage("scope"), "passive");
  assert.equal(nextStage("report"), null);
  assert.equal(stageIndex("validate"), 5);
});

test("stage tool policy keeps network probes out of passive and model stages", () => {
  assert.equal(stageAllowsTool("passive", "security_state"), true, "always-on tools are available");
  assert.equal(stageAllowsTool("passive", "subdomains_passive"), true);
  assert.equal(stageAllowsTool("passive", "bash"), true, "scripts stay available across stages");
  assert.equal(stageAllowsTool("passive", "http_probe"), false, "passive must not touch the target");
  assert.equal(stageAllowsTool("model", "http_probe"), false, "modeling is offline");
  assert.equal(stageAllowsTool("model", "query_cve"), true);
  assert.equal(stageAllowsTool("validate", "http_probe"), true);
  assert.equal(stageAllowsTool("validate", "injection_probe"), true);
  assert.equal(stageAllowsTool("scope", "http_probe"), false);
  assert.ok(stageToolList("enumerate").includes("security_recon"));
  assert.ok(!stageToolList("passive").includes("http_probe"));
});

test("campaign events append to a private jsonl log and read back in order", async () => {
  await withDir(async (dir) => {
    await appendCampaignEvent(dir, "eng-1", {
      rev: 1,
      ts: 1000,
      kind: "stage.enter",
      stage: "enumerate",
      summary: "entered ENUMERATE",
    });
    await appendCampaignEvent(dir, "eng-1", {
      rev: 2,
      ts: 2000,
      kind: "asset.found",
      stage: "enumerate",
      summary: "12 A/CNAME records",
      refs: ["recon_dns"],
    });
    const file = campaignLogPath(dir, "eng-1");
    assert.ok(file.startsWith(path.resolve(dir)));
    const raw = await fs.readFile(file, "utf8");
    assert.equal(raw.trim().split(/\r?\n/).length, 2);

    const all = await readCampaignLog(dir, "eng-1");
    assert.equal(all.length, 2);
    assert.equal(all[0].kind, "stage.enter");
    assert.equal(all[1].summary, "12 A/CNAME records");

    const byStage = await readCampaignLog(dir, "eng-1", { stage: "enumerate" });
    assert.equal(byStage.length, 2);
    assert.equal((await readCampaignLog(dir, "eng-1", { stage: "passive" })).length, 0);
    assert.equal((await readCampaignLog(dir, "eng-1", { since: 1500 })).length, 1);
    assert.equal((await readCampaignLog(dir, "eng-1", { limit: 1 }))[0].ts, 2000);
    assert.deepEqual(await readCampaignLog(dir, "missing-eng"), []);
  });
});

test("campaign log isolates engagements and skips corrupt lines", async () => {
  await withDir(async (dir) => {
    await appendCampaignEvent(dir, "eng-a", { ts: 1, kind: "ledger.write", stage: "scope", summary: "a" });
    const file = path.join(dir, ".morpheus", "security-logs", "eng-a.jsonl");
    await fs.appendFile(file, "not json\n{\"broken\":true}\n");
    await appendCampaignEvent(dir, "eng-b", { ts: 2, kind: "stage.enter", stage: "passive", summary: "b" });
    const a = await readCampaignLog(dir, "eng-a");
    assert.equal(a.length, 1);
    const b = await readCampaignLog(dir, "eng-b");
    assert.equal(b.length, 1);
    assert.equal(b[0].summary, "b");
  });
});

test("campaign log redacts secrets and bounds event payloads", async () => {
  await withDir(async (dir) => {
    const event = await appendCampaignEvent(dir, "eng-secret", {
      ts: 5,
      kind: "finding.added",
      stage: "impact",
      summary: "leaked Authorization: Bearer abcdefghijklmnop123456 and sk-proj-abcdefghijklmnopqrstuvwxyz",
      refs: ["evidence/token-ok.txt"],
      data: {
        note: "password=hunter2 api_key=SUPERSECRET",
        jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz",
        count: 3,
      },
    });
    const stored = (await readCampaignLog(dir, "eng-secret"))[0];
    assert.equal(stored.summary.includes("sk-proj-"), false);
    assert.equal(stored.summary.includes("abcdefghijklmnop123456"), false);
    assert.equal(JSON.stringify(stored).includes("hunter2"), false);
    assert.equal(JSON.stringify(stored).includes("SUPERSECRET"), false);
    assert.equal(JSON.stringify(stored).includes("eyJhbGciOiJIUzI1NiJ9"), false);
    assert.equal(stored.data?.count, 3);
    assert.equal(event.summary.length <= 200, true);
  });
  assert.equal(redactSecrets("password: x").includes("x"), false);
  assert.equal(sanitizeText("a\u0000b\u202ec", 50), "a bc");
  assert.equal(sanitizeData("not an object"), undefined);
  assert.equal(sanitizeData({ big: "x".repeat(5000) })?.big, "x".repeat(200), "oversized strings truncate");
  const oversized = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, "y".repeat(200)]));
  assert.equal(sanitizeData(oversized), undefined, "payloads still over the byte cap are dropped");
});

test("checkpoints derive from events and format one-line trail markers", () => {
  const events = [
    { rev: 1, ts: 1000, kind: "ledger.write" as const, stage: "scope" as const, summary: "w", refs: [] },
    { rev: 2, ts: 2000, kind: "stage.enter" as const, stage: "enumerate" as const, summary: "entered ENUMERATE", refs: [] },
    { rev: 3, ts: 3000, kind: "asset.found" as const, stage: "enumerate" as const, summary: "12 A/CNAME records", refs: ["recon_dns"] },
    { rev: 4, ts: 4000, kind: "blocker.raised" as const, stage: "enumerate" as const, summary: "node missing", refs: [] },
  ];
  const checkpoints = deriveCheckpoints(events);
  assert.equal(checkpoints.length, 3, "ledger writes are hidden by default");
  assert.equal(checkpoints[0].icon, "●");
  assert.equal(checkpoints[2].icon, "✖");
  assert.equal(deriveCheckpoints(events, 20, true).length, 4);
  assert.equal(deriveCheckpoints(events, 2).length, 2);
  const line = formatCheckpointLine(checkpoints[1]);
  assert.match(line, /ENUMERATE · 12 A\/CNAME records \(recon_dns\)/);
  assert.match(formatCheckpointTimeline(checkpoints), /\n/);
  assert.equal(normalizeCampaignEvent({ kind: "asset.found", stage: "enumerate", summary: "x", ts: 10 }, 99).ts, 10);
});
