import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement, saveEngagement } from "../src/core/engagement";
import { emptySecurityState, saveSecurityState, updateSecurityState } from "../src/core/securityState";
import { appendCampaignEvent } from "../src/security/campaign/log";
import { loadSecuritySnapshot, securitySnapshotFromState } from "../src/security/campaign/snapshot";
import { applyEvent } from "../src/protocol/reducer";
import type { SessionSnapshot } from "../src/protocol/types";
import { formatEngagementBlock } from "../src/core/securityPrompt";

const NOW = new Date("2026-01-01T00:00:00.000Z");

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-snapshot-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("security snapshot carries recorded stage, gate, blockers and checkpoints", async () => {
  await withDir(async (dir) => {
    const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
    await saveEngagement(engagement, dir);
    let state = emptySecurityState(engagement.id, NOW);
    state = updateSecurityState(state, {
      objective: "Assess app",
      case: { hypothesis: "Member reaches admin", asset: "app.example.com", method: "GET", path: "/admin", status: "confirmed", evidenceRefs: ["evidence/1.json"] },
      addFindings: [{ title: "IDOR", severity: "high", evidenceRefs: ["evidence/1.json"], rationale: "member read admin", status: "confirmed" }],
    }, NOW);
    state = {
      ...state,
      stage: "fingerprint",
      blockers: [{
        id: "BLK-1", class: "capability", stage: "fingerprint",
        summary: "node missing", wanted: "install node", alternative: "regex pass",
        gatesStage: true, status: "open", createdAt: NOW.getTime(),
      }],
      fingerprintFacts: [{ key: "server", value: "nginx/1.18.0", source: "header", confidence: "high" }],
    };
    await saveSecurityState(state, dir);
    await appendCampaignEvent(dir, engagement.id, { rev: state.revision, ts: NOW.getTime(), kind: "stage.enter", stage: "fingerprint", summary: "entered FINGERPRINT" });
    await appendCampaignEvent(dir, engagement.id, { rev: state.revision, ts: NOW.getTime() + 1000, kind: "fingerprint.recorded", stage: "fingerprint", summary: "server=nginx/1.18.0", refs: ["http_probe"] });

    const snapshot = await loadSecuritySnapshot(dir, { engagementId: engagement.id, now: NOW.getTime() + 2000 });
    assert.ok(snapshot);
    assert.equal(snapshot.target, "app.example.com");
    assert.equal(snapshot.stage, "fingerprint");
    assert.equal(snapshot.stageIndex, 3);
    assert.equal(snapshot.stageCount, 8);
    assert.equal(snapshot.stageName, "FINGERPRINT");
    assert.deepEqual(snapshot.gate, { done: 0, total: 4 });
    assert.equal(snapshot.checklist.length, 4);
    assert.deepEqual(snapshot.findings, { confirmed: 1, candidates: 0 });
    assert.equal(snapshot.blockers.length, 1);
    assert.equal(snapshot.blockers[0].gatesStage, true);
    assert.equal(snapshot.checkpoints.length, 2);
    assert.ok(snapshot.checkpoints[0].summary.includes("entered FINGERPRINT"));
    assert.deepEqual(snapshot.fingerprintFacts, [{ key: "server", value: "nginx/1.18.0" }]);
    assert.equal(snapshot.ledger.behind, 0);

    assert.equal(await loadSecuritySnapshot(dir, { engagementId: "other" }), null);
  });
});

test("security snapshot returns null when no engagement is armed and counts probes behind", async () => {
  await withDir(async (dir) => {
    assert.equal(await loadSecuritySnapshot(dir), null);
    const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
    const state = emptySecurityState(engagement.id, NOW);
    const snapshot = securitySnapshotFromState({ engagement, state, events: [], probesSinceWrite: 4, now: NOW.getTime() + 1000 });
    assert.equal(snapshot.ledger.status, "behind");
    assert.equal(snapshot.ledger.behind, 4);
    assert.match(snapshot.ledger.label, /4 behind/);
  });
});

test("reducer stores and clears security.state snapshots", () => {
  const base: SessionSnapshot = {
    id: "s1", title: "t", cwd: "/tmp", model: "m", createdAt: 1, updatedAt: 1,
    status: "idle", queued: 0, threads: [], fileEdits: [], findings: [],
    workspace: { isGit: false }, seq: 0,
  };
  const engagement = createEngagement({ target: "app.example.com", authorizedBy: "ENG-1" }, NOW);
  const snapshot = securitySnapshotFromState({ engagement, state: emptySecurityState(engagement.id, NOW), events: [] });
  const withSecurity = applyEvent(base, { seq: 1, sessionId: "s1", ts: 2, type: "security.state", snapshot });
  assert.equal(withSecurity.security?.stage, "scope");
  const cleared = applyEvent(withSecurity, { seq: 2, sessionId: "s1", ts: 3, type: "security.state", snapshot: null });
  assert.equal(cleared.security, undefined);
});

test("attack policy forbids silent downgrade and names the structured blocker path", () => {
  const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);
  const block = formatEngagementBlock(engagement);
  assert.doesNotMatch(block, /immediately select another in-scope branch/);
  assert.match(block, /do not silently downgrade/i);
  assert.match(block, /raise_blocker/);
  assert.match(block, /same hypothesis/i);
  assert.match(block, /ask_questions/);
  assert.match(block, /Follow the stage shown in <campaign-digest>/);
  assert.match(block, /advance_stage/);
});
