import type { CampaignEvent, CampaignEventKind, StageId } from "./types";

/**
 * Checkpoints are derived from the campaign event log, never stored twice.
 * A checkpoint answers "how much has this run actually accomplished?" in one
 * line: when, where in the roadmap, what changed, and whether it needs a human.
 */

export type CheckpointMark = "stage" | "milestone" | "blocker" | "write" | "alert";

const MARK_BY_KIND: Record<CampaignEventKind, CheckpointMark> = {
  "stage.enter": "stage",
  "stage.exit": "stage",
  "stage.skip": "alert",
  "stage.tools.requested": "alert",
  "asset.found": "milestone",
  "surface.mapped": "milestone",
  "fingerprint.recorded": "milestone",
  "hypothesis.added": "milestone",
  "case.updated": "milestone",
  "finding.added": "milestone",
  "finding.promoted": "milestone",
  "finding.updated": "milestone",
  "blocker.raised": "blocker",
  "blocker.resolved": "blocker",
  "scope.amended": "alert",
  "substitute.recorded": "alert",
  "evidence.added": "milestone",
  "ledger.write": "write",
};

const ICON_BY_MARK: Record<CheckpointMark, string> = {
  stage: "●",
  milestone: "●",
  alert: "!",
  blocker: "✖",
  write: "·",
};

/** Kinds that are bookkeeping rather than operator-visible trail markers. */
const HIDDEN_BY_DEFAULT = new Set<CampaignEventKind>(["ledger.write", "evidence.added"]);

export interface Checkpoint {
  rev: number;
  ts: number;
  kind: CampaignEventKind;
  stage: StageId;
  summary: string;
  refs: string[];
  mark: CheckpointMark;
  icon: string;
}

export function checkpointMark(kind: CampaignEventKind): CheckpointMark {
  return MARK_BY_KIND[kind] ?? "milestone";
}

export function toCheckpoint(event: CampaignEvent): Checkpoint {
  const mark = checkpointMark(event.kind);
  return {
    rev: event.rev,
    ts: event.ts,
    kind: event.kind,
    stage: event.stage,
    summary: event.summary,
    refs: event.refs,
    mark,
    icon: ICON_BY_MARK[mark],
  };
}

/**
 * Turn an event history into the checkpoint timeline (oldest → newest).
 * Bookkeeping kinds are skipped unless `includeAll` is set.
 */
export function deriveCheckpoints(events: CampaignEvent[], limit: number = 20, includeAll: boolean = false): Checkpoint[] {
  const visible = includeAll
    ? events
    : events.filter((event) => !HIDDEN_BY_DEFAULT.has(event.kind));
  const mapped = visible.map(toCheckpoint);
  return limit > 0 ? mapped.slice(-limit) : mapped;
}

export function formatClock(ts: number): string {
  const date = new Date(ts);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** One timeline row: `09:18 ● ENUMERATE · 12 A/CNAME records (recon_dns)`. */
export function formatCheckpointLine(checkpoint: Checkpoint): string {
  const refs = checkpoint.refs.length ? ` (${checkpoint.refs.slice(0, 2).join(", ")})` : "";
  return `${formatClock(checkpoint.ts)} ${checkpoint.icon} ${checkpoint.stage.toUpperCase()} · ${checkpoint.summary}${refs}`;
}

export function formatCheckpointTimeline(checkpoints: Checkpoint[]): string {
  return checkpoints.map(formatCheckpointLine).join("\n");
}

/** True when a checkpoint should stop the operator and ask for a decision. */
export function checkpointNeedsOperator(checkpoint: Checkpoint): boolean {
  return checkpoint.mark === "blocker";
}
