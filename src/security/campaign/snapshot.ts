import type { Engagement } from "../../core/engagement";
import { loadEngagement } from "../../core/engagement";
import { loadSecurityState, type SecurityState } from "../../core/securityState";
import { STAGES, stageDef } from "./stages";
import { checklistProgress } from "./state";
import { buildPackContext } from "./packs";
import { deriveCheckpoints, type Checkpoint } from "./checkpoints";
import { formatLedgerHealth, ledgerHealth } from "./health";
import { readCampaignLog } from "./log";
import type { BlockerClass, CampaignEvent, ChecklistState, StageId } from "./types";

/**
 * Operator-facing campaign snapshot. Built once from the durable ledger and the
 * event log, then carried by the `security.state` protocol event to the HUD and
 * the /attack plan view. The UI reads recorded stage and checklist state — it
 * never guesses progress from tool names.
 */

export interface SecuritySnapshot {
  engagementId: string;
  target: string;
  revision: number;
  updatedAt: string;
  stage: StageId;
  stageIndex: number;
  stageCount: number;
  stageName: string;
  gate: { done: number; total: number };
  checklist: Array<{ id: string; label: string; state: ChecklistState; reason?: string }>;
  findings: { confirmed: number; candidates: number };
  cases: { total: number; running: number };
  blockers: Array<{
    id: string;
    class: BlockerClass;
    summary: string;
    wanted: string;
    alternative?: string;
    gatesStage: boolean;
    status: "open" | "resolved";
  }>;
  checkpoints: Checkpoint[];
  fingerprintFacts: Array<{ key: string; value: string }>;
  packs: string[];
  coverage: string[];
  nextSteps: string[];
  ledger: { status: "ok" | "behind" | "stale"; label: string; behind: number };
}

export interface SecuritySnapshotInput {
  engagement: Engagement;
  state: SecurityState;
  events?: CampaignEvent[];
  packs?: string[];
  probesSinceWrite?: number;
  now?: number;
}

export function securitySnapshotFromState(input: SecuritySnapshotInput): SecuritySnapshot {
  const { engagement, state } = input;
  const now = input.now ?? Date.now();
  const events = input.events ?? [];
  const stage = state.stage ?? "scope";
  const def = stageDef(stage);
  const progress = checklistProgress(state, stage);
  const health = ledgerHealth({ state, now, probesSinceWrite: input.probesSinceWrite });
  const confirmed = state.findings.filter((finding) =>
    finding.status === "confirmed" || finding.status === "remediated" || finding.status === "retest-passed"
  ).length;
  return {
    engagementId: engagement.id,
    target: engagement.target,
    revision: state.revision,
    updatedAt: state.updatedAt,
    stage,
    stageIndex: def.index,
    stageCount: STAGES.length,
    stageName: def.name,
    gate: { done: progress.done, total: progress.total },
    checklist: progress.items.map((item) => ({
      id: item.id,
      label: item.label,
      state: item.state,
      ...(item.reason ? { reason: item.reason } : {}),
    })),
    findings: { confirmed, candidates: state.findings.length - confirmed },
    cases: { total: state.cases.length, running: state.cases.filter((item) => item.status === "running").length },
    blockers: (state.blockers ?? [])
      .filter((blocker) => blocker.status === "open")
      .map((blocker) => ({
        id: blocker.id,
        class: blocker.class,
        summary: blocker.summary,
        wanted: blocker.wanted,
        ...(blocker.alternative ? { alternative: blocker.alternative } : {}),
        gatesStage: blocker.gatesStage,
        status: blocker.status,
      })),
    checkpoints: deriveCheckpoints(events, 20),
    fingerprintFacts: (state.fingerprintFacts ?? []).map((fact) => ({ key: fact.key, value: fact.value })),
    packs: input.packs ?? buildPackContext(state.fingerprintFacts ?? []).packIds,
    coverage: state.coverage,
    nextSteps: state.nextSteps,
    ledger: { status: health.status, label: formatLedgerHealth(health), behind: health.behind },
  };
}

export interface LoadSecuritySnapshotOptions {
  engagementId?: string;
  probesSinceWrite?: number;
  now?: number;
}

/** Read the workspace engagement, ledger and event log and build the snapshot. Null when no scope is armed. */
export async function loadSecuritySnapshot(
  cwd: string,
  options: LoadSecuritySnapshotOptions = {}
): Promise<SecuritySnapshot | null> {
  const engagement = await loadEngagement(cwd);
  if (!engagement) return null;
  if (options.engagementId && engagement.id !== options.engagementId) return null;
  const state = await loadSecurityState(engagement.id, cwd);
  const events = await readCampaignLog(cwd, engagement.id, { limit: 80 }).catch(() => []);
  return securitySnapshotFromState({
    engagement,
    state,
    events,
    probesSinceWrite: options.probesSinceWrite,
    now: options.now,
  });
}
