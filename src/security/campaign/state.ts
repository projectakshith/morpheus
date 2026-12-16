import { STAGES, stageDef } from "./stages";
import {
  CHECKLIST_STATES,
  isStageId,
  type Blocker,
  type BlockerClass,
  type ChecklistItem,
  type ChecklistState,
  type FingerprintFact,
  type StageId,
  type StageSkip,
  type Substitution,
} from "./types";

/**
 * Durable campaign metadata that lives inside the security ledger:
 * checklist items, blockers, fingerprint facts, substitutions and skip record.
 *
 * Parsing here is deliberately tolerant — a ledger written by an older build
 * simply gains the new fields at their defaults instead of failing to load —
 * while the write-side actions validate strictly before mutating.
 */

export const BLOCKER_CLASSES: readonly BlockerClass[] = ["capability", "credential", "scope", "decision", "evidence"];
export const FINGERPRINT_KEYS = ["server", "framework", "cookie", "language", "waf", "tls", "body", "header"] as const;
export const FINGERPRINT_CONFIDENCE = ["low", "medium", "high"] as const;

export const MAX_CHECKLIST_ITEMS = 80;
export const MAX_BLOCKERS = 40;
export const MAX_FINGERPRINT_FACTS = 40;
export const MAX_SUBSTITUTES = 40;
export const MAX_SKIPPED = 16;

export function checklistItemId(stage: StageId, itemId: string): string {
  return `${stage}:${itemId}`;
}

/** Every stage's checklist, prefilled as `todo`, so progress is always defined. */
export function seedChecklist(): ChecklistItem[] {
  return STAGES.flatMap((stage) =>
    stage.checklist.map((item) => ({
      id: checklistItemId(stage.id, item.id),
      stage: stage.id,
      label: item.label,
      state: "todo" as ChecklistState,
      refs: [],
    }))
  );
}

/** Checklist rows for one stage, synthesising defaults if an old ledger predates them. */
export function stageChecklistItems(state: Pick<{ checklist?: ChecklistItem[] }, "checklist">, stage: StageId): ChecklistItem[] {
  const existing = new Map((state.checklist ?? []).map((item) => [item.id, item]));
  return stageDef(stage).checklist.map((def) => {
    const id = checklistItemId(stage, def.id);
    return existing.get(id) ?? { id, stage, label: def.label, state: "todo" as ChecklistState, refs: [] };
  });
}

export function checklistProgress(
  state: Pick<{ checklist?: ChecklistItem[] }, "checklist">,
  stage: StageId
): { done: number; total: number; items: ChecklistItem[] } {
  const items = stageChecklistItems(state, stage);
  const done = items.filter((item) => item.state === "done" || item.state === "skipped").length;
  return { done, total: items.length, items };
}

function text(value: unknown, limit: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

function stringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((entry) => text(entry, 200)).filter(Boolean))].slice(0, limit);
}

export function parseChecklist(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, ChecklistItem>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const stage = record.stage;
    if (!isStageId(stage)) continue;
    const id = text(record.id, 120);
    const label = text(record.label, 200);
    if (!id || !label) continue;
    const rawState = String(record.state ?? "todo");
    const state: ChecklistState = (CHECKLIST_STATES as readonly string[]).includes(rawState)
      ? (rawState as ChecklistState)
      : "todo";
    const item: ChecklistItem = { id, stage, label, state, refs: stringList(record.refs, 12) };
    const reason = text(record.reason, 300);
    if (reason) item.reason = reason;
    byId.set(id, item);
  }
  return [...byId.values()].slice(0, MAX_CHECKLIST_ITEMS);
}

export function parseBlockers(value: unknown): Blocker[] {
  if (!Array.isArray(value)) return [];
  const out: Blocker[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (!isStageId(record.stage)) continue;
    const cls = String(record.class ?? "");
    if (!(BLOCKER_CLASSES as readonly string[]).includes(cls)) continue;
    const id = text(record.id, 60);
    const summary = text(record.summary, 300);
    const wanted = text(record.wanted, 300);
    if (!id || !summary || !wanted) continue;
    const blocker: Blocker = {
      id,
      class: cls as BlockerClass,
      stage: record.stage,
      summary,
      wanted,
      gatesStage: record.gatesStage === true,
      status: record.status === "resolved" ? "resolved" : "open",
      createdAt: typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : 0,
    };
    const alternative = text(record.alternative, 300);
    if (alternative) blocker.alternative = alternative;
    const resolution = text(record.resolution, 300);
    if (resolution) blocker.resolution = resolution;
    out.push(blocker);
  }
  return out.slice(0, MAX_BLOCKERS);
}

export function parseFingerprintFacts(value: unknown): FingerprintFact[] {
  if (!Array.isArray(value)) return [];
  const out: FingerprintFact[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const key = String(record.key ?? "");
    const valueText = text(record.value, 200);
    if (!(FINGERPRINT_KEYS as readonly string[]).includes(key) || !valueText) continue;
    const confidence = String(record.confidence ?? "medium");
    out.push({
      key: key as FingerprintFact["key"],
      value: valueText,
      source: text(record.source, 120) || "observed",
      confidence: (FINGERPRINT_CONFIDENCE as readonly string[]).includes(confidence)
        ? (confidence as FingerprintFact["confidence"])
        : "medium",
    });
  }
  // Dedupe by key+value, keep the strongest confidence.
  const rank = { low: 0, medium: 1, high: 2 } as const;
  const byKey = new Map<string, FingerprintFact>();
  for (const fact of out) {
    const id = `${fact.key}\u0000${fact.value.toLowerCase()}`;
    const previous = byKey.get(id);
    if (!previous || rank[fact.confidence] > rank[previous.confidence]) byKey.set(id, fact);
  }
  return [...byKey.values()].slice(0, MAX_FINGERPRINT_FACTS);
}

export function parseSubstitutes(value: unknown): Substitution[] {
  if (!Array.isArray(value)) return [];
  const out: Substitution[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (!isStageId(record.stage)) continue;
    const id = text(record.id, 60);
    const originally = text(record.originally, 300);
    const instead = text(record.instead, 300);
    if (!id || !originally || !instead) continue;
    out.push({
      id,
      stage: record.stage,
      originally,
      instead,
      sameHypothesis: record.sameHypothesis === true,
      reason: text(record.reason, 300),
      createdAt: typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : 0,
    });
  }
  return out.slice(0, MAX_SUBSTITUTES);
}

export function parseSkippedStages(value: unknown): StageSkip[] {
  if (!Array.isArray(value)) return [];
  const out: StageSkip[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (!isStageId(record.stage)) continue;
    const reason = text(record.reason, 300);
    if (!reason) continue;
    out.push({
      stage: record.stage,
      reason,
      at: typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0,
    });
  }
  return out.slice(0, MAX_SKIPPED);
}
