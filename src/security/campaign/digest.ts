import type { Engagement } from "../../core/engagement";
import type { SecurityState } from "../../core/securityState";
import { sanitizePromptValue } from "../../core/securityPrompt";
import { STAGES, stageDef } from "./stages";
import { checklistProgress } from "./state";
import { deriveCheckpoints, formatCheckpointLine } from "./checkpoints";
import { formatLedgerHealth, ledgerHealth } from "./health";
import type { CampaignEvent, StageId } from "./types";

/**
 * The campaign digest: a ~400-token, regenerated-every-turn summary that
 * replaces "everything the model might need" with "what this turn needs".
 *
 * Detail stays on disk in the ledger, evidence store and campaign log, reachable
 * through `campaign_log` / `security_state`. The digest is a query over current
 * state, not a transcript, so it reads the same at minute 2 and minute 90.
 */

export interface CampaignDigestOptions {
  engagement: Engagement;
  state: SecurityState;
  events?: CampaignEvent[];
  /** Matched fingerprint context pack ids (populated by the pack mapper). */
  packs?: string[];
  probesSinceWrite?: number;
  now?: number;
}

function safe(value: unknown, limit: number = 200): string {
  return sanitizePromptValue(value, limit);
}

function lastStageEnterAt(events: CampaignEvent[], stage: StageId): number | undefined {
  let latest: number | undefined;
  for (const event of events) {
    if (event.kind === "stage.enter" && event.stage === stage) {
      if (latest === undefined || event.ts > latest) latest = event.ts;
    }
  }
  return latest;
}

export function buildCampaignDigest(options: CampaignDigestOptions): string {
  const { engagement, state } = options;
  const now = options.now ?? Date.now();
  const events = options.events ?? [];
  const stage = state.stage ?? "scope";
  const def = stageDef(stage);
  const progress = checklistProgress(state, stage);
  const health = ledgerHealth({
    state,
    now,
    probesSinceWrite: options.probesSinceWrite,
    stageEnteredAt: lastStageEnterAt(events, stage),
  });

  const lines: string[] = [];
  lines.push(
    `<campaign-digest stage="${stage}" index="${def.index}" of="${STAGES.length}" gate="${progress.done}/${progress.total}" revision="${state.revision}">`
  );
  lines.push(`objective: ${safe(state.objective || "not set", 200)}`);
  lines.push(
    `scope: ${safe(engagement.target, 120)} · ${engagement.allowedMethods.map((m) => safe(m, 12)).join("/")} · ${engagement.maxRequestsPerSecond} rps · expires ${safe(engagement.expiresAt, 10)}`
  );

  const pending = progress.items.filter((item) => item.state !== "done" && item.state !== "skipped");
  if (pending.length) {
    lines.push(
      `gate checklist: ${pending.slice(0, 4).map((item) => `${safe(item.label, 80)}${item.state === "running" ? " (running)" : item.state === "blocked" ? " (blocked)" : ""}`).join("; ")}`
    );
  }

  lines.push(`coverage: ${state.coverage.length ? safe(state.coverage.slice(-4).join(", "), 240) : "none recorded"}`);

  const confirmed = state.findings.filter((finding) =>
    finding.status === "confirmed" || finding.status === "remediated" || finding.status === "retest-passed"
  ).length;
  const runningCases = state.cases.filter((item) => item.status === "running").length;
  lines.push(
    `findings: ${confirmed} confirmed · ${state.findings.length - confirmed} candidate · cases: ${state.cases.length}${runningCases ? ` (${runningCases} running)` : ""}`
  );

  if (state.fingerprintFacts?.length) {
    lines.push(`fingerprint: ${state.fingerprintFacts.slice(-6).map((fact) => `${fact.key}=${safe(fact.value, 60)}`).join(" · ")}`);
  }

  const openBlockers = (state.blockers ?? []).filter((blocker) => blocker.status === "open");
  if (openBlockers.length) {
    lines.push(
      `blockers: ${openBlockers.slice(0, 4).map((blocker) => `${safe(blocker.summary, 120)}${blocker.gatesStage ? " [GATES STAGE — ASK OPERATOR]" : ""}`).join("; ")}`
    );
  }

  lines.push(`ledger: ${formatLedgerHealth(health)}`);
  if (state.nextSteps.length) {
    lines.push(`next: ${safe(state.nextSteps.slice(0, 3).join(" → "), 240)}`);
  }

  const checkpoints = deriveCheckpoints(events, 4);
  if (checkpoints.length) {
    lines.push("recent checkpoints:");
    for (const checkpoint of checkpoints) lines.push(`  ${safe(formatCheckpointLine(checkpoint), 220)}`);
  }

  if (options.packs?.length) lines.push(`context packs: ${options.packs.map((pack) => safe(pack, 60)).join(", ")}`);

  lines.push("</campaign-digest>");
  return lines.join("\n");
}
