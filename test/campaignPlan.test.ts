import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import { emptySecurityState, saveSecurityState } from "../src/core/securityState";
import { appendCampaignEvent } from "../src/security/campaign/log";
import { securitySnapshotFromState } from "../src/security/campaign/snapshot";
import { formatAttackPlan, formatCheckpointsView } from "../src/security/campaign/plan";
import { attackCommand, checkpointsCommand } from "../src/commands/attack";
import type { CommandContext } from "../src/commands/types";
import type { Thread } from "../src/core/thread";

const NOW = new Date("2026-01-01T00:00:00.000Z");

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-plan-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function makeCtx(cwd: string) {
  const threads: Thread[] = [];
  let history: string[] = [];
  const ctx = {
    taskText: "/attack plan",
    cwd,
    baseURL: "",
    currentModel: "test",
    setCurrentModel: () => {},
    setIsModelSelectorOpen: () => {},
    setThreads: (action: Thread[] | ((prev: Thread[]) => Thread[])) => {
      const next = typeof action === "function" ? action(threads) : action;
      threads.splice(0, threads.length, ...next);
    },
    setPromptHistory: (action: string[] | ((prev: string[]) => string[])) => {
      history = typeof action === "function" ? action(history) : action;
    },
    threadsCount: 0,
    startTurn: () => {},
    setTaskObjective: () => {},
  } as unknown as CommandContext;
  return { ctx, threads };
}

function sampleSnapshot() {
  const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
  const base = emptySecurityState(engagement.id, NOW);
  const state = {
    ...base,
    revision: 7,
    stage: "enumerate" as const,
    objective: "Map the app surface",
    nextSteps: ["Port sweep", "Route auth matrix"],
    findings: [{ id: "FIND-1", title: "IDOR on /api/orders", severity: "high", evidenceRefs: ["evidence/1.json"], rationale: "member read admin order", status: "confirmed" as const }],
    checklist: base.checklist.map((item) =>
      item.id === "enumerate:dns" ? { ...item, state: "done" as const }
        : item.id === "enumerate:ports" ? { ...item, state: "running" as const }
          : item.id === "enumerate:tech" ? { ...item, state: "skipped" as const, reason: "no banner" }
            : item
    ),
    blockers: [{
      id: "BLK-1", class: "capability" as const, stage: "enumerate" as const,
      summary: "js-intel limited: node missing", wanted: "install node",
      alternative: "regex pass (weaker)", gatesStage: true, status: "open" as const, createdAt: NOW.getTime(),
    }],
    fingerprintFacts: [{ key: "server" as const, value: "nginx/1.18.0", source: "header", confidence: "high" as const }],
  };
  const events = [
    { rev: 1, ts: NOW.getTime(), kind: "stage.enter" as const, stage: "enumerate" as const, summary: "entered ENUMERATE (3/8)", refs: [] },
    { rev: 2, ts: NOW.getTime() + 1000, kind: "asset.found" as const, stage: "enumerate" as const, summary: "12 A/CNAME records", refs: ["recon_dns"] },
  ];
  return { engagement, state, snapshot: securitySnapshotFromState({ engagement, state, events, now: NOW.getTime() + 2000 }) };
}

test("attack plan view renders stage, checklist glyphs, needs-you queue, packs and tools", () => {
  const { snapshot } = sampleSnapshot();
  const plan = formatAttackPlan(snapshot);
  assert.match(plan, /^ATTACK PLAN · app\.example\.com · ledger rev 7/);
  assert.match(plan, /STAGE 3\/8 · ENUMERATE · gate 2\/5/);
  assert.match(plan, /✓ DNS records resolved and attributed/);
  assert.match(plan, /◌ Ports \/ services \/ TLS assessed/);
  assert.match(plan, /- Initial stack and header fingerprint recorded — no banner/);
  assert.match(plan, /○ Virtual hosts identified/);
  assert.match(plan, /NEEDS YOU \(1\)/);
  assert.match(plan, /- BLK-1 \[capability, gates stage\] js-intel limited: node missing/);
  assert.match(plan, /wanted: install node/);
  assert.match(plan, /alternative: regex pass \(weaker\)/);
  assert.match(plan, /1 confirmed · 0 candidate · cases 0 \(0 running\)/);
  assert.match(plan, /packs: nginx/);
  assert.match(plan, /server=nginx\/1\.18\.0/);
  assert.match(plan, /TOOLS THIS STAGE\nsecurity_state, field_guide, campaign_log/);
  assert.match(plan, /LEDGER  LEDGER/);
});

test("checkpoint view renders the timeline and handles an empty log", () => {
  const { snapshot } = sampleSnapshot();
  const timeline = formatCheckpointsView(snapshot);
  assert.match(timeline, /^CHECKPOINTS · app\.example\.com · 2 shown/);
  assert.match(timeline, /entered ENUMERATE \(3\/8\)/);
  assert.match(timeline, /12 A\/CNAME records \(recon_dns\)/);
  const empty = formatCheckpointsView({ ...snapshot, checkpoints: [] });
  assert.match(empty, /No checkpoints recorded yet/);
});

test("/attack plan and /checkpoints render recorded campaign state in a thread", async () => {
  await withDir(async (dir) => {
    const { ctx, threads } = makeCtx(dir);
    assert.equal(await attackCommand.execute("/attack plan", ctx), true);
    assert.match(threads.at(-1)?.response ?? "", /No active engagement/);

    const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
    await saveEngagement(engagement, dir);
    await saveSecurityState({
      ...emptySecurityState(engagement.id, NOW),
      revision: 3,
      stage: "enumerate",
      checklist: emptySecurityState(engagement.id, NOW).checklist.map((item) =>
        item.id === "enumerate:dns" ? { ...item, state: "done" as const } : item
      ),
    }, dir);
    await appendCampaignEvent(dir, engagement.id, {
      rev: 3, ts: NOW.getTime(), kind: "stage.enter", stage: "enumerate", summary: "entered ENUMERATE (3/8)", refs: [],
    });

    const { ctx: planCtx, threads: planThreads } = makeCtx(dir);
    await attackCommand.execute("/attack plan", planCtx);
    const plan = planThreads.at(-1)?.response ?? "";
    assert.match(plan, /STAGE 3\/8 · ENUMERATE · gate 1\/5/);
    assert.match(plan, /✓ DNS records resolved and attributed/);

    assert.equal(checkpointsCommand.matches("/checkpoints"), true);
    await checkpointsCommand.execute("/checkpoints", planCtx);
    const timeline = planThreads.at(-1)?.response ?? "";
    assert.match(timeline, /^CHECKPOINTS · app\.example\.com/);
    assert.match(timeline, /entered ENUMERATE \(3\/8\)/);

    await attackCommand.execute("/attack checkpoints", planCtx);
    assert.match(planThreads.at(-1)?.response ?? "", /^CHECKPOINTS · app\.example\.com/);
  });
});
