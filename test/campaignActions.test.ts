import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import {
  applyAddFingerprint,
  applyAdvanceStage,
  applyChecklistUpdate,
  applyRaiseBlocker,
  applyResolveBlocker,
  applySkipStage,
  applySubstitute,
  createSecurityStateTool,
  emptySecurityState,
  createSecurityReportTool,
  loadSecurityState,
  saveSecurityState,
} from "../src/core/securityState";
import {
  activateSecuritySession,
  beginSecuritySession,
  deactivateSecuritySession,
} from "../src/core/securitySession";
import { evaluateStageGate, formatStageGate } from "../src/security/campaign/stageGate";
import { checklistProgress } from "../src/security/campaign/state";
import { readCampaignLog } from "../src/security/campaign/log";
import { createCampaignLogTool } from "../src/tools/campaignLog";
import type { CampaignEvent } from "../src/security/campaign/types";

const NOW = new Date("2026-01-01T00:00:00.000Z");
const NOW_MS = NOW.getTime();

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-actions-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function outputOf(result: unknown): string {
  return typeof result === "string" ? result : String((result as { output?: unknown })?.output ?? "");
}

test("checklist updates write progress, require reasons for skip/block, and reject bad input", () => {
  let state = emptySecurityState("eng-1", NOW);
  state = applyChecklistUpdate(state, { itemId: "objective", status: "done" }, NOW_MS);
  assert.equal(checklistProgress(state, "scope").done, 1);
  assert.equal(checklistProgress(state, "scope").items.find((item) => item.id === "scope:objective")?.state, "done");

  assert.throws(() => applyChecklistUpdate(state, { itemId: "scope", status: "skipped" }), /reason is required/i);
  assert.throws(() => applyChecklistUpdate(state, { itemId: "nope", status: "done" }), /Unknown checklist item 'nope'/);
  assert.throws(() => applyChecklistUpdate(state, { itemId: "scope", status: "wild" }), /status must be one of/);
  assert.throws(() => applyChecklistUpdate(state, { itemId: "scope", status: "blocked", reason: "password=hunter2" }), /raw secret/);

  state = applyChecklistUpdate(state, { itemId: "scope", status: "skipped", reason: "operator pre-approved scope" }, NOW_MS);
  const item = checklistProgress(state, "scope").items.find((entry) => entry.id === "scope:scope");
  assert.equal(item?.state, "skipped");
  assert.equal(item?.reason, "operator pre-approved scope");
  assert.equal(checklistProgress(state, "scope").done, 2);
});

test("stage gate requires checklist completion and stage evidence before advancing", () => {
  let state = emptySecurityState("eng-2", NOW);
  const initial = evaluateStageGate({ state, events: [], now: NOW_MS });
  assert.equal(initial.allowed, false);
  assert.equal(initial.next, "passive");
  assert.ok(initial.reasons.some((reason) => reason.includes("Objective and success evidence recorded")));
  assert.match(formatStageGate(initial), /1\/8 SCOPE · gate 0\/2 · cannot advance/);
  assert.throws(() => applyAdvanceStage(state, { events: [], now: NOW_MS }), /cannot advance/);

  state = applyChecklistUpdate(state, { itemId: "objective", status: "done" });
  state = applyChecklistUpdate(state, { itemId: "scope", status: "done" });
  const scopeGate = evaluateStageGate({ state, events: [] });
  assert.equal(scopeGate.allowed, true);
  state = applyAdvanceStage(state, { events: [], now: NOW_MS });
  assert.equal(state.stage, "passive");

  for (const id of ["ct-logs", "wayback", "dns-history", "artifacts"]) {
    state = applyChecklistUpdate(state, { itemId: `passive:${id}`, status: "skipped", reason: "no passive sources reachable" });
  }
  state = applyAdvanceStage(state, { events: [], now: NOW_MS });
  assert.equal(state.stage, "enumerate");

  for (const id of ["dns", "ports", "vhosts", "routes", "tech"]) {
    state = applyChecklistUpdate(state, { itemId: `enumerate:${id}`, status: "done" });
  }
  const noEvidence = evaluateStageGate({ state, events: [] });
  assert.equal(noEvidence.allowed, false);
  assert.ok(noEvidence.reasons.some((reason) => reason.includes("no evidence recorded for ENUMERATE")));
  assert.throws(() => applyAdvanceStage(state, { events: [] }), /no evidence recorded for ENUMERATE/);

  const evidence: CampaignEvent[] = [
    { rev: 1, ts: 1, kind: "asset.found", stage: "enumerate", summary: "12 A records", refs: [] },
  ];
  assert.equal(evaluateStageGate({ state, events: evidence }).allowed, true);
  state = applyAdvanceStage(state, { events: evidence, now: NOW_MS });
  assert.equal(state.stage, "fingerprint");
  assert.throws(() => applyAdvanceStage(state, { events: evidence, to: "validate" }), /cannot advance|next stage only/);
});

test("open gating blockers stop the stage from advancing until resolved", () => {
  let state = emptySecurityState("eng-3", NOW);
  state = applyChecklistUpdate(state, { itemId: "objective", status: "done" });
  state = applyChecklistUpdate(state, { itemId: "scope", status: "done" });
  state = applyRaiseBlocker(state, {
    blockerClass: "credential",
    summary: "member cookie missing",
    wanted: "member session cookie",
    alternative: "anonymous-only checks (weaker)",
    gatesStage: true,
  }, NOW_MS);
  assert.equal(state.blockers.length, 1);
  assert.equal(state.blockers[0].id, "BLK-1");
  assert.equal(state.blockers[0].status, "open");
  assert.equal(state.blockers[0].alternative, "anonymous-only checks (weaker)");

  const gate = evaluateStageGate({ state, events: [] });
  assert.equal(gate.allowed, false);
  assert.ok(gate.reasons.some((reason) => reason.includes("open blocker BLK-1: member cookie missing")));
  assert.throws(() => applyAdvanceStage(state, { events: [] }), /open blocker BLK-1/);

  assert.throws(() => applyRaiseBlocker(state, { blockerClass: "magic", summary: "x", wanted: "y" }), /blockerClass must be one of/);
  assert.throws(() => applyRaiseBlocker(state, { blockerClass: "scope", summary: "", wanted: "y" }), /summary must not be empty/);
  assert.throws(() => applyResolveBlocker(state, { blockerId: "BLK-9", resolution: "x" }), /Unknown blocker id/);

  state = applyResolveBlocker(state, { blockerId: "BLK-1", resolution: "operator supplied test account cookie" }, NOW_MS);
  assert.equal(state.blockers[0].status, "resolved");
  assert.equal(state.blockers[0].resolution, "operator supplied test account cookie");
  assert.throws(() => applyResolveBlocker(state, { blockerId: "BLK-1", resolution: "again" }), /already resolved/);
  state = applyAdvanceStage(state, { events: [], now: NOW_MS });
  assert.equal(state.stage, "passive");
});

test("skip_stage requires a reason, records the skip, and moves one stage", () => {
  let state = { ...emptySecurityState("eng-4", NOW), stage: "passive" as const };
  assert.throws(() => applySkipStage(state, { reason: " " }), /reason must not be empty/);
  state = applySkipStage(state, { reason: "no passive sources reachable", now: 123 });
  assert.equal(state.stage, "enumerate");
  assert.deepEqual(state.skipped, [{ stage: "passive", reason: "no passive sources reachable", at: 123 }]);
  assert.throws(() => applySkipStage({ ...state, stage: "report" }, { reason: "done" }), /final stage/);
});

test("substitute only accepts same-hypothesis alternatives; fingerprint facts validate and dedupe", () => {
  let state = emptySecurityState("eng-5", NOW);
  assert.throws(
    () => applySubstitute(state, { originally: "sqlmap", instead: "manual timing", sameHypothesis: false, reason: "missing binary" }),
    /same-hypothesis alternatives only/
  );
  state = applySubstitute(state, { originally: "sqlmap", instead: "manual boolean probe", sameHypothesis: true, reason: "sqlmap not installed" }, 456);
  assert.equal(state.substitutes.length, 1);
  assert.equal(state.substitutes[0].id, "SUB-1");
  assert.equal(state.substitutes[0].sameHypothesis, true);
  assert.throws(() => applySubstitute(state, { originally: "a", instead: "b", sameHypothesis: true, reason: "api_key=SECRET" }), /raw secret/);

  assert.throws(() => applyAddFingerprint(state, { fingerprintKey: "kernel", fingerprintValue: "5.4" }), /fingerprintKey must be one of/);
  state = applyAddFingerprint(state, { fingerprintKey: "server", fingerprintValue: "nginx/1.18.0", confidence: "high", source: "header" });
  assert.equal(state.fingerprintFacts.length, 1);
  state = applyAddFingerprint(state, { fingerprintKey: "server", fingerprintValue: "NGINX/1.18.0", confidence: "low" });
  assert.equal(state.fingerprintFacts.length, 1, "same key+value updates instead of duplicating");
  assert.equal(state.fingerprintFacts[0].confidence, "low");
  assert.throws(() => applyAddFingerprint(state, { fingerprintKey: "server", fingerprintValue: "nginx", confidence: "sure" }), /confidence must be one of/);
});

test("security_state tool actions persist, append checkpoints, and campaign_log recalls them", async () => {
  await withDir(async (dir) => {
    const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
    await saveEngagement(engagement, dir);
    await saveSecurityState(emptySecurityState(engagement.id, NOW), dir);
    const tool = createSecurityStateTool();
    const call = async (args: Record<string, unknown>) => {
      const result = await tool.execute(args, dir);
      return outputOf(result);
    };

    await call({ action: "set_objective", objective: "Map the app surface" });
    await call({ action: "update_checklist", itemId: "objective", status: "done" });
    await call({ action: "update_checklist", itemId: "scope", status: "done" });
    const advanced = await call({ action: "advance_stage" });
    assert.match(advanced, /stage: PASSIVE OSINT/);

    await call({ action: "record_milestone", milestoneKind: "asset.found", summary: "12 A records for app.example.com", evidenceRefs: ["recon_dns"] });
    const badMilestone = await call({ action: "record_milestone", milestoneKind: "stage.exit", summary: "nope" });
    assert.match(badMilestone, /milestoneKind must be one of/);

    const blocker = await call({
      action: "raise_blocker",
      blockerClass: "capability",
      summary: "node missing for JS mining",
      wanted: "install node",
      alternative: "regex pass (weaker)",
      gatesStage: true,
    });
    assert.match(blocker, /blockers:\n- BLK-1 \[capability, gates stage\] node missing for JS mining/);
    assert.match(blocker, /wanted: install node/);

    const skipped = await call({ action: "skip_stage", reason: "WAF blocks every request" });
    assert.match(skipped, /stage: ENUMERATE/);

    const state = await loadSecurityState(engagement.id, dir);
    assert.equal(state.stage, "enumerate");
    assert.equal(state.blockers[0].id, "BLK-1");
    assert.deepEqual(state.skipped.map((entry) => entry.stage), ["passive"]);

    const log = await readCampaignLog(dir, engagement.id);
    const kinds = log.map((event) => event.kind);
    assert.ok(kinds.includes("stage.enter"));
    assert.ok(kinds.includes("blocker.raised"));
    assert.ok(kinds.includes("stage.skip"));
    assert.ok(kinds.includes("asset.found"));
    assert.ok(kinds.includes("ledger.write"));
    const enterEnumerate = log.find((event) => event.kind === "stage.enter" && event.stage === "enumerate");
    assert.match(enterEnumerate?.summary ?? "", /entered ENUMERATE \(3\/8\)/);
    const skip = log.find((event) => event.kind === "stage.skip");
    assert.equal(skip?.stage, "passive");
    assert.match(skip?.summary ?? "", /WAF blocks every request/);
    const asset = log.find((event) => event.kind === "asset.found");
    assert.equal(asset?.stage, "passive");
    assert.equal(asset?.summary, "12 A records for app.example.com");
    assert.deepEqual(asset?.refs, ["recon_dns"]);

    const recall = createCampaignLogTool();
    const all = outputOf(await recall.execute({}, dir));
    assert.match(all, /entered PASSIVE OSINT/);
    assert.match(all, /12 A records for app\.example\.com/);
    assert.match(all, /BLK-1|node missing for JS mining/);
    const filteredStage = outputOf(await recall.execute({ stage: "enumerate" }, dir));
    assert.match(filteredStage, /entered ENUMERATE/);
    assert.doesNotMatch(filteredStage, /12 A records/);
    const filteredKind = outputOf(await recall.execute({ kind: "asset.found" }, dir));
    assert.match(filteredKind, /12 A records/);
    assert.doesNotMatch(filteredKind, /BLK-1|node missing for JS mining/);
    const raw = outputOf(await recall.execute({ raw: true, limit: 50 }, dir));
    assert.match(raw, /advanced to PASSIVE OSINT/);
    const badFilter = outputOf(await recall.execute({ stage: "nowhere" }, dir));
    assert.match(badFilter, /stage must be one of/);
  });
});

test("a new attack session does not adopt an old workspace engagement", async () => {
  await withDir(async (dir) => {
    const oldEngagement = createEngagement({ target: "old.example.com", authorizedBy: "OLD" }, NOW);
    await saveEngagement(oldEngagement, dir);
    await saveSecurityState({
      ...emptySecurityState(oldEngagement.id, NOW),
      objective: "Assess old.example.com secret old objective",
      findings: [{ id: "FIND-OLD", title: "Old finding", evidenceRefs: ["evidence/old.json"], rationale: "old", status: "confirmed" }],
    }, dir);
    try {
      // Bare /attack: attack mode active, target pending, no engagementId.
      beginSecuritySession();
      const ledgerTool = createSecurityStateTool();
      const read = await ledgerTool.execute({ action: "read" }, dir);
      const readText = outputOf(read);
      assert.match(readText, /No engagement is armed for this attack session/);
      assert.doesNotMatch(readText, /old\.example\.com|FIND-OLD|secret old objective/);

      const write = await ledgerTool.execute({ action: "set_objective", objective: "new objective" }, dir);
      assert.match(outputOf(write), /No engagement is armed for this attack session/);
      assert.equal((await loadSecurityState(oldEngagement.id, dir)).objective, "Assess old.example.com secret old objective");

      const log = await createCampaignLogTool().execute({ raw: true }, dir);
      assert.match(outputOf(log), /No engagement is armed for this attack session/);
      const report = await createSecurityReportTool().execute({ format: "markdown" }, dir);
      assert.match(outputOf(report), /No engagement is armed for this attack session/);

      // A different engagement id in the same workspace is not this session's scope.
      const other = createEngagement({ target: "new.example.com", authorizedBy: "NEW" }, NOW);
      activateSecuritySession(other);
      const mismatch = await ledgerTool.execute({ action: "read" }, dir);
      assert.match(outputOf(mismatch), /not armed for this attack session/);
      assert.doesNotMatch(outputOf(mismatch), /old\.example\.com/);

      // Explicitly activating the saved engagement works.
      activateSecuritySession(oldEngagement);
      const armed = await ledgerTool.execute({ action: "read" }, dir);
      assert.match(outputOf(armed), /Assess old\.example\.com secret old objective/);
    } finally {
      deactivateSecuritySession();
    }
  });
});

test("security_state reports blocker secrets and unknown blockers without writing", async () => {
  await withDir(async (dir) => {
    const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
    await saveEngagement(engagement, dir);
    await saveSecurityState(emptySecurityState(engagement.id, NOW), dir);
    const tool = createSecurityStateTool();
    const result = await tool.execute({
      action: "raise_blocker",
      blockerClass: "credential",
      summary: "need token",
      wanted: "password=hunter2",
    }, dir);
    assert.match(outputOf(result), /raw secret/);
    const state = await loadSecurityState(engagement.id, dir);
    assert.equal(state.revision, 0);
    assert.equal(state.blockers.length, 0);
    assert.equal((await readCampaignLog(dir, engagement.id)).length, 0);
  });
});
