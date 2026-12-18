import type { SecurityState } from "../../core/securityState";
import { stageDef } from "./stages";
import type { CampaignEventInput } from "./types";

/**
 * Turns a ledger diff into campaign checkpoint events. Called after every
 * `security_state` write, so the timeline is a faithful record of what the
 * model actually persisted — no separate bookkeeping for the model to forget.
 */

function byId<T extends { id: string }>(items: readonly T[] | undefined): Map<string, T> {
  return new Map((items ?? []).map((item) => [item.id, item]));
}

const PROMOTION_STATUSES = new Set(["confirmed", "remediated", "retest-passed"]);

export function deriveCampaignEvents(
  before: SecurityState | null,
  after: SecurityState,
  context: { action: string }
): CampaignEventInput[] {
  const events: CampaignEventInput[] = [];
  const stage = after.stage ?? "scope";
  const now = Date.now();

  if (before && before.stage !== after.stage) {
    const def = stageDef(after.stage);
    const newSkip = (after.skipped ?? []).find(
      (skip) => skip.stage === before.stage && !(before.skipped ?? []).some((prev) => prev.stage === skip.stage && prev.at === skip.at && prev.reason === skip.reason)
    );
    if (newSkip) {
      events.push({
        kind: "stage.skip",
        stage: before.stage,
        summary: `skipped ${stageDef(newSkip.stage).name}: ${newSkip.reason}`,
        refs: [newSkip.stage],
      });
    }
    events.push({
      kind: "stage.enter",
      stage,
      summary: `entered ${def.name} (${def.index + 1}/8)`,
      refs: [],
    });
  }

  const previousCases = byId(before?.cases);
  for (const item of after.cases) {
    const previous = previousCases.get(item.id);
    if (!previous) {
      events.push({
        kind: "hypothesis.added",
        stage,
        summary: `${item.id} [${item.status}] ${item.hypothesis}`,
        refs: [item.id, ...item.evidenceRefs],
      });
    } else if (previous.status !== item.status || previous.observed !== item.observed) {
      events.push({
        kind: "case.updated",
        stage,
        summary: `${item.id} ${previous.status} → ${item.status}${item.observed ? `: ${item.observed}` : ""}`,
        refs: [item.id, ...item.evidenceRefs],
      });
    }
  }

  const previousFindings = byId(before?.findings);
  for (const finding of after.findings) {
    const previous = previousFindings.get(finding.id);
    if (!previous) {
      events.push({
        kind: "finding.added",
        stage,
        summary: `${finding.id} [${finding.status}] ${finding.title}`,
        refs: [...finding.evidenceRefs],
      });
    } else if (previous.status !== finding.status) {
      events.push({
        kind: PROMOTION_STATUSES.has(finding.status) ? "finding.promoted" : "finding.updated",
        stage,
        summary: `${finding.id} ${previous.status} → ${finding.status}: ${finding.title}`,
        refs: [...finding.evidenceRefs],
      });
    }
  }

  const previousBlockers = byId(before?.blockers);
  for (const blocker of after.blockers ?? []) {
    const previous = previousBlockers.get(blocker.id);
    if (!previous) {
      events.push({
        kind: "blocker.raised",
        stage: blocker.stage,
        summary: `${blocker.summary}${blocker.gatesStage ? " [gates stage]" : ""}${blocker.alternative ? ` · alt: ${blocker.alternative}` : ""}`,
        refs: [blocker.id],
      });
    } else if (previous.status !== blocker.status) {
      events.push({
        kind: "blocker.resolved",
        stage: blocker.stage,
        summary: `${blocker.id} ${blocker.status}${blocker.resolution ? `: ${blocker.resolution}` : ""}`,
        refs: [blocker.id],
      });
    }
  }

  const previousFacts = new Set((before?.fingerprintFacts ?? []).map((fact) => `${fact.key}\u0000${fact.value.toLowerCase()}`));
  for (const fact of after.fingerprintFacts ?? []) {
    if (!previousFacts.has(`${fact.key}\u0000${fact.value.toLowerCase()}`)) {
      events.push({
        kind: "fingerprint.recorded",
        stage,
        summary: `${fact.key}=${fact.value}`,
        refs: [fact.source],
      });
    }
  }

  const previousSubstitutes = new Set((before?.substitutes ?? []).map((item) => item.id));
  for (const substitution of after.substitutes ?? []) {
    if (!previousSubstitutes.has(substitution.id)) {
      events.push({
        kind: "substitute.recorded",
        stage: substitution.stage,
        summary: `instead of "${substitution.originally}" using "${substitution.instead}" (same hypothesis): ${substitution.reason}`,
        refs: [substitution.id],
      });
    }
  }

  events.push({ kind: "ledger.write", stage, summary: context.action || "ledger write", refs: [], ts: now });
  return events;
}
