/**
 * Campaign trail data model.
 *
 * A "checkpoint" here is a trail marker, not a file snapshot: one immutable,
 * timestamped record of something the campaign accomplished. Markers are
 * derived from the append-only event log (`security-logs/<engagementId>.jsonl`),
 * so the full state is reconstructable and the history stays auditable after
 * the model's context has been compacted away.
 */

export const STAGE_IDS = [
  "scope",
  "passive",
  "enumerate",
  "fingerprint",
  "model",
  "validate",
  "impact",
  "report",
] as const;

export type StageId = (typeof STAGE_IDS)[number];

export const CAMPAIGN_EVENT_KINDS = [
  "stage.enter",
  "stage.exit",
  "stage.skip",
  "stage.tools.requested",
  "asset.found",
  "surface.mapped",
  "fingerprint.recorded",
  "hypothesis.added",
  "case.updated",
  "finding.added",
  "finding.promoted",
  "finding.updated",
  "blocker.raised",
  "blocker.resolved",
  "scope.amended",
  "substitute.recorded",
  "evidence.added",
  "ledger.write",
] as const;

export type CampaignEventKind = (typeof CAMPAIGN_EVENT_KINDS)[number];

/** Event kinds the model records directly with `security_state record_milestone`. */
export const MILESTONE_KINDS = ["asset.found", "surface.mapped", "evidence.added"] as const;

/** One appended line in the campaign log. Sanitised before it is written. */
export interface CampaignEvent {
  rev: number;
  ts: number;
  kind: CampaignEventKind;
  stage: StageId;
  summary: string;
  refs: string[];
  data?: Record<string, unknown>;
}

export interface CampaignEventInput {
  rev?: number;
  ts?: number;
  kind: CampaignEventKind;
  stage: StageId;
  summary: string;
  refs?: string[];
  data?: Record<string, unknown>;
}

export type BlockerClass = "capability" | "credential" | "scope" | "decision" | "evidence";

export interface Blocker {
  id: string;
  class: BlockerClass;
  stage: StageId;
  summary: string;
  wanted: string;
  alternative?: string;
  gatesStage: boolean;
  status: "open" | "resolved";
  resolution?: string;
  createdAt: number;
}

export interface FingerprintFact {
  key: "server" | "framework" | "cookie" | "language" | "waf" | "tls" | "body" | "header";
  value: string;
  source: string;
  confidence: "low" | "medium" | "high";
}

export interface Substitution {
  id: string;
  stage: StageId;
  originally: string;
  instead: string;
  sameHypothesis: boolean;
  reason: string;
  createdAt: number;
}

export interface StageSkip {
  stage: StageId;
  reason: string;
  at: number;
}

export type ChecklistState = "todo" | "running" | "done" | "blocked" | "skipped";

export interface ChecklistItem {
  id: string;
  stage: StageId;
  label: string;
  state: ChecklistState;
  reason?: string;
  refs: string[];
}

export const CHECKLIST_STATES: readonly ChecklistState[] = ["todo", "running", "done", "blocked", "skipped"];

export function isStageId(value: unknown): value is StageId {
  return typeof value === "string" && (STAGE_IDS as readonly string[]).includes(value);
}
