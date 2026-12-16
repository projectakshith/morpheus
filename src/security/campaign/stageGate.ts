import type { SecurityState } from "../../core/securityState";
import { nextStage, stageDef } from "./stages";
import { checklistProgress } from "./state";
import { ledgerHealth, LEDGER_BEHIND_LIMIT } from "./health";
import { formatCheckpointLine } from "./checkpoints";
import type { CampaignEvent, StageId } from "./types";

/**
 * Stage gates: advancing the roadmap requires the current stage's checklist to
 * be done or explicitly skipped, at least one qualifying evidence event recorded
 * during this stage, and no open blocker marked as gating. A stage that cannot
 * be completed is exited with `skip_stage` and a reason — never silently.
 */

export interface StageGateEvaluation {
  stage: StageId;
  next: StageId | null;
  allowed: boolean;
  reasons: string[];
  progress: { done: number; total: number };
  pending: string[];
}

/** Events recorded for `stage` since its most recent `stage.enter` marker. */
export function eventsForCurrentStage(events: readonly CampaignEvent[], stage: StageId): CampaignEvent[] {
  let start = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    if (events[index].kind === "stage.enter" && events[index].stage === stage) {
      start = index;
      break;
    }
  }
  if (start < 0) return events.filter((event) => event.stage === stage);
  return events.slice(start + 1).filter((event) => event.stage === stage);
}

export function evaluateStageGate(input: {
  state: SecurityState;
  events?: readonly CampaignEvent[];
  probesSinceWrite?: number;
  now?: number;
}): StageGateEvaluation {
  const { state } = input;
  const events = input.events ?? [];
  const stage = state.stage ?? "scope";
  const def = stageDef(stage);
  const next = nextStage(stage);
  const progress = checklistProgress(state, stage);
  const reasons: string[] = [];
  const pendingItems = progress.items.filter((item) => item.state !== "done" && item.state !== "skipped");

  if (!next) {
    reasons.push(`${def.name} is the final stage; finish the report instead of advancing`);
  }
  if (pendingItems.length > 0) {
    for (const item of pendingItems) {
      if (item.state === "blocked") {
        reasons.push(`checklist blocked: ${item.label}${item.reason ? ` — ${item.reason}` : ""}`);
      } else {
        reasons.push(`checklist incomplete: ${item.label}`);
      }
    }
  }
  if (def.requires.length > 0) {
    const stageEvents = eventsForCurrentStage(events, stage);
    const satisfied = stageEvents.some((event) => def.requires.includes(event.kind));
    if (!satisfied) {
      reasons.push(`no evidence recorded for ${def.name}: need at least one of ${def.requires.join(", ")} (record it with security_state before advancing)`);
    }
  }
  const gating = (state.blockers ?? []).filter(
    (blocker) => blocker.status === "open" && blocker.gatesStage && blocker.stage === stage
  );
  for (const blocker of gating) {
    reasons.push(`open blocker ${blocker.id}: ${blocker.summary} — ask the operator with ask_questions, then resolve_blocker`);
  }
  if ((input.probesSinceWrite ?? 0) >= LEDGER_BEHIND_LIMIT) {
    reasons.push(`ledger is ${input.probesSinceWrite} activity calls behind; write the results to security_state first`);
  }
  const health = ledgerHealth({ state, probesSinceWrite: input.probesSinceWrite, now: input.now });
  if (health.behind >= LEDGER_BEHIND_LIMIT && !reasons.some((reason) => reason.startsWith("ledger is"))) {
    reasons.push(`ledger is ${health.behind} activity calls behind; write the results to security_state first`);
  }

  return {
    stage,
    next,
    allowed: reasons.length === 0,
    reasons,
    progress: { done: progress.done, total: progress.total },
    pending: pendingItems.map((item) => item.label),
  };
}

export function formatStageGate(evaluation: StageGateEvaluation): string {
  const def = stageDef(evaluation.stage);
  const head = `${def.index + 1}/8 ${def.name} · gate ${evaluation.progress.done}/${evaluation.progress.total}`;
  if (evaluation.allowed) return `${head} · ready to advance to ${evaluation.next ? stageDef(evaluation.next).name : "done"}`;
  return `${head} · cannot advance:\n- ${evaluation.reasons.join("\n- ")}`;
}

/** Render the current stage checklist for the operator-facing plan view. */
export function formatStageChecklist(state: SecurityState): string {
  const stage = state.stage ?? "scope";
  const progress = checklistProgress(state, stage);
  const mark: Record<string, string> = { done: "[x]", skipped: "[~]", running: "[>]", blocked: "[!]", todo: "[ ]" };
  return progress.items
    .map((item) => `${mark[item.state] ?? "[ ]"} ${item.label}${item.reason ? ` — ${item.reason}` : ""}`)
    .join("\n");
}

export { formatCheckpointLine };
