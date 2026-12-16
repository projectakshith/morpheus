import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ToolDefinition } from "./types";
import { formatError } from "../utils/errors";
import { commitFileSnapshot } from "../utils/atomicFile";
import { loadEngagement } from "./engagement";
import { loadArmedEngagement } from "./securitySession";
import { sanitizePromptValue } from "./securityPrompt";
import { buildSecurityReport, type ReportFormat } from "../security/report";
import { SQLiteEvidenceStore, defaultEvidenceDbPath } from "../security/evidence/db";
import {
  BLOCKER_CLASSES,
  FINGERPRINT_CONFIDENCE,
  FINGERPRINT_KEYS,
  MAX_BLOCKERS,
  MAX_FINGERPRINT_FACTS,
  MAX_SUBSTITUTES,
  checklistItemId,
  checklistProgress,
  parseBlockers,
  parseChecklist,
  parseFingerprintFacts,
  parseSkippedStages,
  parseSubstitutes,
  seedChecklist,
} from "../security/campaign/state";
import { nextStage, stageDef, stageIndex } from "../security/campaign/stages";
import { evaluateStageGate, formatStageGate } from "../security/campaign/stageGate";
import { appendCampaignEvent, readCampaignLog } from "../security/campaign/log";
import { deriveCampaignEvents } from "../security/campaign/milestones";
import {
  CHECKLIST_STATES,
  MILESTONE_KINDS,
  STAGE_IDS,
  isStageId,
  type Blocker,
  type BlockerClass,
  type CampaignEvent,
  type CampaignEventKind,
  type ChecklistItem,
  type ChecklistState,
  type FingerprintFact,
  type StageId,
  type StageSkip,
  type Substitution,
} from "../security/campaign/types";

/**
 * Mirrors security-state cases into durable ledger intents (idempotent by
 * externalRef `case:<id>`): planned→open, running/blocked→claimed,
 * confirmed/rejected→concluded with the case's observed text and evidence.
 * Terminal intents are never rewritten. Called after every ledger save from
 * the security_state tool, so the SQLite blackboard and the JSON state move
 * together instead of existing as parallel test-only structures.
 */
export async function syncCasesToLedger(state: SecurityState, cwd: string = process.cwd()): Promise<{ synced: number }> {
  const store = new SQLiteEvidenceStore(defaultEvidenceDbPath(cwd));
  store.initSync();
  let synced = 0;
  try {
    for (const securityCase of state.cases) {
      const externalRef = `case:${securityCase.id}`;
      let intent = store.findIntentByExternalRef(state.engagementId, externalRef);
      if (!intent) {
        const id = store.createIntent({
          engagementId: state.engagementId,
          asset: securityCase.asset,
          method: securityCase.method || undefined,
          path: securityCase.path || undefined,
          hypothesis: securityCase.hypothesis,
          evidenceRefs: securityCase.evidenceRefs,
          externalRef,
        });
        intent = store.getIntent(id);
        if (!intent || intent.id === undefined) continue;
      }
      if (intent.status === "concluded" || intent.status === "abandoned") {
        synced += 1;
        continue;
      }
      if (securityCase.status === "running" || securityCase.status === "blocked") {
        if (intent.status === "open") {
          store.claimIntent(intent.id!, securityCase.identity || "security_state");
        }
      } else if (securityCase.status === "confirmed") {
        store.concludeIntent(intent.id!, securityCase.observed || securityCase.hypothesis, securityCase.evidenceRefs);
      } else if (securityCase.status === "rejected") {
        store.concludeIntent(intent.id!, `rejected: ${securityCase.observed || securityCase.hypothesis}`, securityCase.evidenceRefs);
      }
      synced += 1;
    }
  } finally {
    store.close();
  }
  return { synced };
}

export const SECURITY_CASE_STATUSES = ["planned", "running", "confirmed", "rejected", "blocked"] as const;
export type SecurityCaseStatus = (typeof SECURITY_CASE_STATUSES)[number];
export const SECURITY_FINDING_STATUSES = ["candidate", "needs-validation", "confirmed", "rejected", "inconclusive", "remediated", "retest-passed"] as const;
export type SecurityFindingStatus = (typeof SECURITY_FINDING_STATUSES)[number];

export interface SecurityFinding {
  id: string;
  title: string;
  severity?: string;
  evidenceRefs: string[];
  rationale: string;
  status: SecurityFindingStatus;
}

export interface SecurityCase {
  id: string;
  hypothesis: string;
  asset: string;
  method: string;
  path: string;
  identity: string;
  expected: string;
  observed: string;
  status: SecurityCaseStatus;
  evidenceRefs: string[];
  updatedAt: string;
}

export interface SecurityState {
  version: 1;
  revision: number;
  engagementId: string;
  objective: string;
  coverage: string[];
  nextSteps: string[];
  cases: SecurityCase[];
  updatedAt: string;
  findings: SecurityFinding[];
  /** Active stage in the offensive roadmap (src/security/campaign/stages.ts). */
  stage: StageId;
  /** Per-stage checklist items; seeded for every stage so progress is always defined. */
  checklist: ChecklistItem[];
  /** Structured blockers: what the model needs from the operator, why, and an alternative. */
  blockers: Blocker[];
  /** Observed stack facts that select context packs and CVE lookups. */
  fingerprintFacts: FingerprintFact[];
  /** Audit trail of substituted (downgraded) approaches. */
  substitutes: Substitution[];
  /** Stages explicitly skipped, with reasons. */
  skipped: StageSkip[];
}

export interface SecurityCaseInput {
  id?: string;
  hypothesis: string;
  asset: string;
  method?: string;
  path?: string;
  identity?: string;
  expected?: string;
  observed?: string;
  status?: SecurityCaseStatus;
  evidenceRefs?: string[];
}

export interface SecurityStatePatch {
  objective?: string;
  addCoverage?: string[];
  addNextSteps?: string[];
  case?: SecurityCaseInput;
  addFindings?: Array<{ title: string; severity?: string; evidenceRefs: string[]; rationale?: string; status?: string }>;
  updateFinding?: { id: string; status: string; evidenceRefs?: string[]; rationale?: string };
  retireNextSteps?: string[];
}

const STATE_FILE = path.join(".morpheus", "security-state.json");
const MAX_STATE_BYTES = 48_000;
const MAX_CASES = 40;
const MAX_LIST = 24;
const MAX_TEXT = 500;
const MAX_REF = 200;
const SECRET_PATTERN =
  /(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|(?:password|api[_-]?key|access[_-]?token|secret)\s*[:=]\s*\S+)/i;

/**
 * Attack mode is a credentials workflow: tokens, cookies and extracted secrets
 * are the findings. The ledger lives in a 0600 file inside the engagement
 * workspace, so an operator-declared unrestricted engagement may record them
 * verbatim instead of being forced into a redacted reference it cannot use.
 */
let allowRawSecrets = false;

export function setSecurityStateSecretPolicy(allow: boolean): void {
  allowRawSecrets = allow;
}

function clean(value: unknown, limit: number, label: string, allowEmpty = false): string {
  const text = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!allowEmpty && !text) throw new Error(`${label} must not be empty.`);
  if (text.length > limit) throw new Error(`${label} must be at most ${limit} characters.`);
  if (!allowRawSecrets && SECRET_PATTERN.test(text)) throw new Error(`${label} contains a possible raw secret; store a redacted evidence reference instead.`);
  return text;
}

function list(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list.`);
  if (value.length > MAX_LIST) throw new Error(`${label} accepts at most ${MAX_LIST} entries.`);
  return [...new Set(value.map((item) => clean(item, MAX_REF, label)))];
}

function status(value: unknown): SecurityCaseStatus {
  const normalized = String(value ?? "planned").toLowerCase();
  if (!SECURITY_CASE_STATUSES.includes(normalized as SecurityCaseStatus)) {
    throw new Error(`status must be one of: ${SECURITY_CASE_STATUSES.join(", ")}.`);
  }
  return normalized as SecurityCaseStatus;
}

function findingStatus(value: unknown): SecurityFindingStatus {
  const legacy: Record<string, SecurityFindingStatus> = { planned: "candidate", running: "needs-validation", blocked: "inconclusive" };
  const normalized = String(value ?? "candidate").toLowerCase();
  const mapped = legacy[normalized] ?? normalized;
  if (!SECURITY_FINDING_STATUSES.includes(mapped as SecurityFindingStatus)) {
    throw new Error(`finding status must be one of: ${SECURITY_FINDING_STATUSES.join(", ")}.`);
  }
  return mapped as SecurityFindingStatus;
}

function caseId(value: unknown): string {
  const id = clean(value, 40, "caseId");
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error("caseId may contain only letters, digits, dot, underscore, and dash.");
  return id;
}

function parseCase(value: unknown): SecurityCase {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Each case must be an object.");
  const raw = value as Record<string, unknown>;
  return {
    id: caseId(raw.id),
    hypothesis: clean(raw.hypothesis, MAX_TEXT, "hypothesis"),
    asset: clean(raw.asset, MAX_REF, "asset"),
    method: clean(raw.method, 12, "method", true).toUpperCase(),
    path: clean(raw.path, MAX_TEXT, "path", true),
    identity: clean(raw.identity, MAX_REF, "identity", true),
    expected: clean(raw.expected, MAX_TEXT, "expected", true),
    observed: clean(raw.observed, MAX_TEXT, "observed", true),
    status: status(raw.status),
    evidenceRefs: list(raw.evidenceRefs ?? [], "evidenceRefs"),
    updatedAt: clean(raw.updatedAt, 40, "updatedAt"),
  };
}

function clone(state: SecurityState): SecurityState {
  return JSON.parse(JSON.stringify(state)) as SecurityState;
}

function bounded(state: SecurityState): SecurityState {
  if (JSON.stringify(state).length > MAX_STATE_BYTES) {
    throw new Error(`Security state exceeds ${MAX_STATE_BYTES} characters; keep summaries short and use evidence references.`);
  }
  return state;
}

/** Loose shape accepted by `normalize`: persisted ledgers may predate newer fields. */
interface RawSecurityState {
  version?: unknown;
  revision?: unknown;
  engagementId?: unknown;
  objective?: unknown;
  coverage?: unknown;
  nextSteps?: unknown;
  cases?: unknown;
  findings?: unknown;
  updatedAt?: unknown;
  stage?: unknown;
  checklist?: unknown;
  blockers?: unknown;
  fingerprintFacts?: unknown;
  substitutes?: unknown;
  skipped?: unknown;
}

function normalize(state: RawSecurityState): SecurityState {
  if (state.version !== 1 || !Number.isSafeInteger(state.revision) || (state.revision as number) < 0) {
    throw new Error("Unsupported security state.");
  }
  if (!state.engagementId || typeof state.engagementId !== "string") throw new Error("Security state is missing an engagement id.");
  if (!Array.isArray(state.cases) || state.cases.length > MAX_CASES) throw new Error(`Security state accepts at most ${MAX_CASES} cases.`);
  if (!Array.isArray(state.findings)) throw new Error("Security state findings must be an array.");
  return bounded({
    version: 1,
    revision: state.revision as number,
    engagementId: state.engagementId,
    objective: clean(state.objective, MAX_TEXT, "objective", true),
    coverage: list(state.coverage, "coverage"),
    nextSteps: list(state.nextSteps, "nextSteps"),
    stage: isStageId(state.stage) ? state.stage : "scope",
    checklist: parseChecklist(state.checklist ?? []),
    blockers: parseBlockers(state.blockers ?? []),
    fingerprintFacts: parseFingerprintFacts(state.fingerprintFacts ?? []),
    substitutes: parseSubstitutes(state.substitutes ?? []),
    skipped: parseSkippedStages(state.skipped ?? []),
    cases: state.cases.map(parseCase),
    findings: state.findings.map((raw) => {
      const finding = raw as Partial<SecurityFinding>;
      const normalizedFinding = {
        id: clean(String(finding.id ?? ""), 80, "finding id"),
        title: clean(String(finding.title ?? ""), 300, "finding title"),
        severity: finding.severity,
        evidenceRefs: list(finding.evidenceRefs ?? [], "finding evidenceRefs").slice(0, 64),
        rationale: clean(String(finding.rationale ?? ""), MAX_TEXT, "finding rationale", true),
        status: findingStatus(finding.status),
      };
      if (["confirmed", "remediated", "retest-passed"].includes(normalizedFinding.status) &&
          (!normalizedFinding.evidenceRefs.length || !normalizedFinding.rationale)) {
        throw new Error(`${normalizedFinding.status} findings require evidence references and a rationale.`);
      }
      return normalizedFinding;
    }),
    updatedAt: clean(state.updatedAt, 40, "updatedAt"),
  });
}

export function securityStatePath(cwd: string = process.cwd(), engagementId?: string): string {
  // Keep each engagement's ledger independent; retain the legacy path for migration.
  return path.resolve(cwd, engagementId
    ? path.join(".morpheus", "security-states", `${encodeURIComponent(engagementId)}.json`)
    : STATE_FILE);
}

export function emptySecurityState(engagementId: string, now: Date = new Date()): SecurityState {
  return {
    version: 1,
    revision: 0,
    engagementId,
    objective: "",
    coverage: [],
    nextSteps: [],
    cases: [],
    findings: [],
    updatedAt: now.toISOString(),
    stage: "scope",
    checklist: seedChecklist(),
    blockers: [],
    fingerprintFacts: [],
    substitutes: [],
    skipped: [],
  };
}

export async function loadSecurityState(engagementId: string, cwd: string = process.cwd()): Promise<SecurityState> {
  let raw: string;
  try {
    raw = await fs.readFile(securityStatePath(cwd, engagementId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try {
      // An older ledger may be adopted only by its original engagement.
      const legacy = await fs.readFile(securityStatePath(cwd), "utf8");
      const parsed = JSON.parse(legacy) as { engagementId?: string };
      if (parsed.engagementId !== engagementId) return emptySecurityState(engagementId);
      raw = legacy;
    } catch (legacyError) {
      if ((legacyError as NodeJS.ErrnoException).code === "ENOENT") return emptySecurityState(engagementId);
      throw legacyError;
    }
  }
  return Promise.resolve(raw).then(
    (raw) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Security state is not valid JSON.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Security state must be an object.");
      const record = parsed as Record<string, unknown>;
      if (record.engagementId !== engagementId) throw new Error("Security state belongs to a different engagement.");
      return normalize({
        version: 1,
        revision: Number(record.revision),
        engagementId,
        objective: String(record.objective ?? ""),
        coverage: Array.isArray(record.coverage) ? record.coverage as string[] : [],
        nextSteps: Array.isArray(record.nextSteps) ? record.nextSteps as string[] : [],
        cases: Array.isArray(record.cases) ? record.cases as SecurityCase[] : [],
        findings: Array.isArray(record.findings) ? record.findings as SecurityFinding[] : [],
        stage: record.stage,
        checklist: record.checklist,
        blockers: record.blockers,
        fingerprintFacts: record.fingerprintFacts,
        substitutes: record.substitutes,
        skipped: record.skipped,
        updatedAt: String(record.updatedAt ?? ""),
      });
    }
  );
}

export async function saveSecurityState(
  state: SecurityState,
  cwd: string = process.cwd(),
  expectedRevision?: number
): Promise<string> {
  const next = normalize(state);
  const filePath = securityStatePath(cwd, next.engagementId);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let currentRaw: string | null = null;
  try {
    currentRaw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (expectedRevision !== undefined) {
    const actualRevision = currentRaw === null ? 0 : Number((JSON.parse(currentRaw) as { revision?: unknown }).revision);
    if (actualRevision !== expectedRevision) {
      throw new Error(`Security state changed since revision ${expectedRevision}; re-read and retry.`);
    }
    if (next.revision !== expectedRevision + 1) {
      throw new Error(`Security state update must advance revision ${expectedRevision} to ${expectedRevision + 1}.`);
    }
  }
  const expectedHash = currentRaw === null ? null : createHash("sha256").update(currentRaw).digest("hex");
  await commitFileSnapshot(filePath, `${JSON.stringify(next, null, 2)}\n`, expectedHash);
  await fs.chmod(filePath, 0o600);
  return filePath;
}

export async function saveCheckpoint(engagementId: string, cwd: string = process.cwd()): Promise<string> {
  const engagement = await loadEngagement(cwd);
  if (!engagement) throw new Error("No engagement found; cannot save checkpoint without engagement scope.");
  if (engagement.id !== engagementId) throw new Error("Checkpoint engagement does not match the active workspace engagement.");
  const state = await loadSecurityState(engagement.id, cwd);
  if (state.engagementId !== engagementId) throw new Error("Security state belongs to a different engagement.");
  const checkpointData = {
    engagementId,
    state,
    savedAt: new Date().toISOString(),
  };
  const CHECKPOINT_DIR = path.join(cwd, ".morpheus", "checkpoints");
  await fs.mkdir(CHECKPOINT_DIR, { recursive: true });
  const checkpointId = `checkpoint-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const checkpointPath = path.join(CHECKPOINT_DIR, `${checkpointId}.json`);
  const tmpCheckpointPath = `${checkpointPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeFile(tmpCheckpointPath, `${JSON.stringify(checkpointData, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.chmod(tmpCheckpointPath, 0o600);
  await fs.rename(tmpCheckpointPath, checkpointPath);
  return checkpointPath;
}

export async function loadLatestCheckpoint(engagementId: string, cwd: string = process.cwd()): Promise<SecurityState | null> {
  const CHECKPOINT_DIR = path.join(cwd, ".morpheus", "checkpoints");
  await fs.mkdir(CHECKPOINT_DIR, { recursive: true });
  const files = await fs.readdir(CHECKPOINT_DIR);
  const checkpoints: Array<{ savedAt: number; state: SecurityState }> = [];
  for (const file of files.filter((name) => name.startsWith("checkpoint-") && name.endsWith(".json"))) {
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(CHECKPOINT_DIR, file), "utf8")) as {
        engagementId?: unknown;
        savedAt?: unknown;
        state?: Record<string, unknown>;
      };
      if (parsed.engagementId !== engagementId || parsed.state?.engagementId !== engagementId) continue;
      const savedAt = typeof parsed.savedAt === "string" ? Date.parse(parsed.savedAt) : NaN;
      if (!Number.isFinite(savedAt)) continue;
      const state = normalize({
        version: 1,
        revision: Number(parsed.state.revision),
        engagementId,
        objective: String(parsed.state.objective ?? ""),
        coverage: Array.isArray(parsed.state.coverage) ? parsed.state.coverage : [],
        nextSteps: Array.isArray(parsed.state.nextSteps) ? parsed.state.nextSteps : [],
        cases: Array.isArray(parsed.state.cases) ? parsed.state.cases : [],
        findings: Array.isArray(parsed.state.findings) ? parsed.state.findings : [],
        stage: parsed.state.stage,
        checklist: parsed.state.checklist,
        blockers: parsed.state.blockers,
        fingerprintFacts: parsed.state.fingerprintFacts,
        substitutes: parsed.state.substitutes,
        skipped: parsed.state.skipped,
        updatedAt: String(parsed.state.updatedAt ?? ""),
      });
      checkpoints.push({ savedAt, state });
    } catch {
      // Ignore malformed or unreadable checkpoints; never relabel their identity.
    }
  }
  checkpoints.sort((a, b) => b.savedAt - a.savedAt);
  return checkpoints[0]?.state ?? null;
}

function nextCaseId(cases: SecurityCase[]): string {
  const highest = cases.reduce((max, item) => {
    const match = /^CASE-(\d+)$/.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `CASE-${highest + 1}`;
}

function upsertCase(state: SecurityState, input: SecurityCaseInput, now: Date): SecurityCase[] {
  const targetId = input.id ? caseId(input.id) : nextCaseId(state.cases);
  const existing = state.cases.find((item) => item.id === targetId);
  if (!existing && state.cases.length >= MAX_CASES) throw new Error(`Security state accepts at most ${MAX_CASES} cases.`);
  const next: SecurityCase = {
    id: targetId,
    hypothesis: clean(input.hypothesis, MAX_TEXT, "hypothesis"),
    asset: clean(input.asset, MAX_REF, "asset"),
    method: clean(input.method ?? existing?.method ?? "", 12, "method", true).toUpperCase(),
    path: clean(input.path ?? existing?.path ?? "", MAX_TEXT, "path", true),
    identity: clean(input.identity ?? existing?.identity ?? "", MAX_REF, "identity", true),
    expected: clean(input.expected ?? existing?.expected ?? "", MAX_TEXT, "expected", true),
    observed: clean(input.observed ?? existing?.observed ?? "", MAX_TEXT, "observed", true),
    status: input.status ? status(input.status) : existing?.status ?? "planned",
    evidenceRefs: input.evidenceRefs ? list(input.evidenceRefs, "evidenceRefs") : existing?.evidenceRefs ?? [],
    updatedAt: now.toISOString(),
  };
  const cases = existing
    ? state.cases.map((item) => item.id === targetId ? next : item)
    : [...state.cases, next];
  return cases;
}

export function updateSecurityState(
  state: SecurityState,
  patch: SecurityStatePatch,
  now: Date = new Date()
): SecurityState {
  const next = clone(state);
  if (patch.objective !== undefined) next.objective = clean(patch.objective, MAX_TEXT, "objective", true);
  if (patch.addCoverage) next.coverage = [...new Set([...next.coverage, ...list(patch.addCoverage, "coverage")])];
  if (patch.addNextSteps) next.nextSteps = [...new Set([...next.nextSteps, ...list(patch.addNextSteps, "nextSteps")])];
  if (next.coverage.length > MAX_LIST) throw new Error(`coverage accepts at most ${MAX_LIST} entries.`);
  if (next.nextSteps.length > MAX_LIST) throw new Error(`nextSteps accepts at most ${MAX_LIST} entries.`);
  if (patch.case) next.cases = upsertCase(next, patch.case, now);
  if (patch.addFindings) {
    const merged = [...next.findings];
    for (const f of patch.addFindings) {
      const title = clean(String(f.title ?? ""), 300, "finding title");
      const evidenceRefs = list(f.evidenceRefs ?? [], "finding evidenceRefs").slice(0, 64);
      const key = `${title.toLocaleLowerCase()}\u0000${String(f.severity ?? "")}\u0000${[...evidenceRefs].sort().join("\u0000")}`;
      const duplicate = merged.some(existing =>
        `${existing.title.toLocaleLowerCase()}\u0000${String(existing.severity ?? "")}\u0000${[...existing.evidenceRefs].sort().join("\u0000")}` === key
      );
      if (duplicate) continue;
      merged.push({
        id: `FIND-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        title,
        severity: f.severity,
        evidenceRefs,
        rationale: clean(String(f.rationale ?? ""), MAX_TEXT, "finding rationale", true),
        status: findingStatus(f.status),
      });
    }
    next.findings = merged;
  }
  if (patch.updateFinding) {
    const index = next.findings.findIndex((item) => item.id === patch.updateFinding!.id);
    if (index < 0) throw new Error(`Unknown finding id: ${patch.updateFinding.id}.`);
    const current = next.findings[index];
    const requested = findingStatus(patch.updateFinding.status);
    const transitions: Record<SecurityFindingStatus, SecurityFindingStatus[]> = {
      candidate: ["needs-validation", "rejected", "inconclusive"],
      "needs-validation": ["confirmed", "rejected", "inconclusive"],
      confirmed: ["remediated"],
      rejected: ["candidate", "needs-validation"],
      inconclusive: ["needs-validation", "rejected"],
      remediated: ["retest-passed", "confirmed"],
      "retest-passed": [],
    };
    if (requested !== current.status && !transitions[current.status].includes(requested)) {
      throw new Error(`Invalid finding transition: ${current.status} to ${requested}.`);
    }
    const updated = {
      ...current,
      evidenceRefs: patch.updateFinding.evidenceRefs
        ? list(patch.updateFinding.evidenceRefs, "finding evidenceRefs").slice(0, 64)
        : current.evidenceRefs,
      rationale: patch.updateFinding.rationale === undefined
        ? current.rationale
        : clean(patch.updateFinding.rationale, MAX_TEXT, "finding rationale"),
      status: requested,
    };
    if (["confirmed", "remediated", "retest-passed"].includes(requested) &&
        (!updated.evidenceRefs.length || !updated.rationale)) {
      throw new Error(`${requested} findings require evidence references and a rationale.`);
    }
    next.findings[index] = updated;
  }
  if (patch.retireNextSteps) {
    const retired = new Set(list(patch.retireNextSteps, "retireNextSteps"));
    next.nextSteps = next.nextSteps.filter((step) => !retired.has(step));
  }
  next.revision += 1;
  next.updatedAt = now.toISOString();
  return normalize(next);
}

export function formatSecurityStateBlock(state: SecurityState, full = false): string {
  const cases = full ? state.cases : state.cases.slice(-10);
  const findings = full ? state.findings : state.findings.slice(-10);
  const stage = state.stage ?? "scope";
  const progress = checklistProgress(state, stage);
  const mark: Record<string, string> = { done: "[x]", skipped: "[~]", running: "[>]", blocked: "[!]", todo: "[ ]" };
  const lines = [
    `<security-state revision="${state.revision}">`,
    `objective: ${sanitizePromptValue(state.objective || "not set", MAX_TEXT)}`,
    `stage: ${stageDef(stage).name} · gate ${progress.done}/${progress.total}`,
    ...(full
      ? [`checklist: ${progress.items.map((item) => `${mark[item.state] ?? "[ ]"} ${sanitizePromptValue(item.label, 100)}${item.reason ? ` (${sanitizePromptValue(item.reason, 80)})` : ""}`).join(" | ")}`]
      : []),
    `coverage: ${state.coverage.length ? state.coverage.map((item) => sanitizePromptValue(item, MAX_REF)).join("; ") : "none"}`,
    `next steps: ${state.nextSteps.length ? state.nextSteps.map((item) => sanitizePromptValue(item, MAX_REF)).join("; ") : "none"}`,
    "cases:",
  ];
  if (cases.length === 0) {
    lines.push("- none");
  } else {
    for (const item of cases) {
      const target = [item.method, item.path].filter(Boolean).join(" ");
      const evidence = item.evidenceRefs.length ? item.evidenceRefs.map((ref) => sanitizePromptValue(ref, MAX_REF)).join(", ") : "none";
      lines.push(
        `- ${sanitizePromptValue(item.id, 40)} [${item.status}] ${sanitizePromptValue(item.hypothesis, MAX_TEXT)} | ${sanitizePromptValue(target || item.asset, MAX_TEXT)} | observed: ${sanitizePromptValue(item.observed || "not recorded", MAX_TEXT)} | evidence: ${evidence}`
      );
    }
  }
  if (findings.length > 0) {
    lines.push("findings:");
    for (const item of findings) {
      const evidence = item.evidenceRefs.length ? item.evidenceRefs.map((ref) => sanitizePromptValue(ref, MAX_REF)).join(", ") : "none";
      lines.push(
        `- ${sanitizePromptValue(item.id, 40)} [${item.status}] ${sanitizePromptValue(item.title, MAX_TEXT)} | rationale: ${sanitizePromptValue(item.rationale || "not recorded", MAX_TEXT)} | evidence: ${evidence}`
      );
    }
  }
  const openBlockers = (state.blockers ?? []).filter((blocker) => blocker.status === "open");
  if (openBlockers.length) {
    lines.push("blockers:");
    for (const blocker of openBlockers) {
      lines.push(
        `- ${sanitizePromptValue(blocker.id, 40)} [${blocker.class}${blocker.gatesStage ? ", gates stage" : ""}] ${sanitizePromptValue(blocker.summary, MAX_TEXT)} | wanted: ${sanitizePromptValue(blocker.wanted, MAX_TEXT)}${blocker.alternative ? ` | alternative: ${sanitizePromptValue(blocker.alternative, MAX_TEXT)}` : ""}`
      );
    }
  }
  lines.push("Update this ledger with security_state after each meaningful test. Keep credentials and raw secrets out; store redacted evidence references.");
  lines.push("</security-state>");
  return lines.join("\n");
}

function arrayArg(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be a list.`);
  return value.map((item) => clean(item, MAX_REF, label));
}

/* ------------------------------------------------------------------ */
/* Campaign actions: checklist, stage gates, blockers, substitutes,    */
/* fingerprint facts. Pure functions returning the next ledger state.  */
/* ------------------------------------------------------------------ */

function withRevision(previous: SecurityState, next: SecurityState, now: Date): SecurityState {
  return { ...next, revision: previous.revision + 1, updatedAt: now.toISOString() };
}

/** Full seeded checklist with any stored progress re-applied. */
export function ensureChecklistItems(state: Pick<SecurityState, "checklist">): ChecklistItem[] {
  const seeded = seedChecklist();
  const existing = new Map((state.checklist ?? []).map((item) => [item.id, item]));
  return seeded.map((item) => existing.get(item.id) ?? item);
}

export function applyChecklistUpdate(
  state: SecurityState,
  input: { itemId?: unknown; status?: unknown; reason?: unknown; refs?: unknown },
  now: number = Date.now()
): SecurityState {
  const all = ensureChecklistItems(state);
  const wantedStatus = String(input.status ?? "").trim().toLowerCase();
  if (!(CHECKLIST_STATES as readonly string[]).includes(wantedStatus)) {
    throw new Error(`status must be one of: ${CHECKLIST_STATES.join(", ")}.`);
  }
  const rawId = String(input.itemId ?? "").trim();
  const stage = state.stage ?? "scope";
  let index = all.findIndex((item) => item.id === rawId);
  if (index < 0 && rawId && !rawId.includes(":")) {
    const scoped = checklistItemId(stage, rawId);
    index = all.findIndex((item) => item.id === scoped);
  }
  if (index < 0) {
    const available = all.filter((item) => item.stage === stage).map((item) => `${item.id} (${item.label})`).join("; ");
    throw new Error(`Unknown checklist item '${rawId}'. Current stage items: ${available}`);
  }
  const status = wantedStatus as ChecklistState;
  const reason = input.reason !== undefined && String(input.reason).trim() ? clean(input.reason, 300, "reason") : undefined;
  if ((status === "skipped" || status === "blocked") && !reason) {
    throw new Error(`A reason is required when marking a checklist item ${status}.`);
  }
  const current = all[index];
  const extraRefs = Array.isArray(input.refs) ? input.refs.map((ref) => clean(ref, MAX_REF, "evidenceRefs")) : [];
  const refs = [...new Set([...current.refs, ...extraRefs])].slice(0, 12);
  const updated: ChecklistItem = { ...current, state: status, refs };
  if (reason) updated.reason = reason;
  else delete updated.reason;
  all[index] = updated;
  return { ...state, checklist: all };
}

export function applyAdvanceStage(
  state: SecurityState,
  input: { events?: CampaignEvent[]; to?: unknown; now?: number } = {}
): SecurityState {
  const stage = state.stage ?? "scope";
  const gate = evaluateStageGate({ state, events: input.events ?? [], now: input.now });
  if (gate.next === null) {
    throw new Error(`${stageDef(stage).name} is the final stage; there is no next stage to advance to.`);
  }
  if (!gate.allowed) {
    throw new Error(formatStageGate(gate));
  }
  const target = input.to === undefined || input.to === null || String(input.to).trim() === ""
    ? gate.next
    : String(input.to).trim().toLowerCase();
  if (!isStageId(target)) throw new Error(`targetStage must be one of: ${STAGE_IDS.join(", ")}.`);
  if (stageIndex(target) !== stageIndex(stage) + 1) {
    throw new Error(`advance_stage moves to the next stage only (${stageDef(gate.next).name}); use skip_stage with a reason to leave a stage one at a time.`);
  }
  return { ...state, stage: target };
}

export function applySkipStage(
  state: SecurityState,
  input: { reason?: unknown; now?: number } = {}
): SecurityState {
  const stage = state.stage ?? "scope";
  const next = nextStage(stage);
  if (!next) throw new Error(`${stageDef(stage).name} is the final stage; there is nothing to skip.`);
  const reason = clean(input.reason, 300, "reason");
  return {
    ...state,
    stage: next,
    skipped: [...(state.skipped ?? []), { stage, reason, at: input.now ?? Date.now() }],
  };
}

function nextNumberedId(ids: Array<{ id: string }>, prefix: string): string {
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  const highest = ids.reduce((max, item) => {
    const match = pattern.exec(item.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `${prefix}-${highest + 1}`;
}

export function applyRaiseBlocker(
  state: SecurityState,
  input: { blockerClass?: unknown; summary?: unknown; wanted?: unknown; alternative?: unknown; gatesStage?: unknown },
  now: number = Date.now()
): SecurityState {
  const cls = String(input.blockerClass ?? "").trim().toLowerCase();
  if (!(BLOCKER_CLASSES as readonly string[]).includes(cls)) {
    throw new Error(`blockerClass must be one of: ${BLOCKER_CLASSES.join(", ")}.`);
  }
  const blockers = [...(state.blockers ?? [])];
  if (blockers.length >= MAX_BLOCKERS) throw new Error(`security state accepts at most ${MAX_BLOCKERS} blockers.`);
  const alternative = input.alternative !== undefined && String(input.alternative).trim()
    ? clean(input.alternative, 300, "alternative")
    : undefined;
  const blocker: Blocker = {
    id: nextNumberedId(blockers, "BLK"),
    class: cls as BlockerClass,
    stage: state.stage ?? "scope",
    summary: clean(input.summary, 300, "summary"),
    wanted: clean(input.wanted, 300, "wanted"),
    ...(alternative ? { alternative } : {}),
    gatesStage: input.gatesStage === true,
    status: "open",
    createdAt: now,
  };
  blockers.push(blocker);
  return { ...state, blockers };
}

export function applyResolveBlocker(
  state: SecurityState,
  input: { blockerId?: unknown; resolution?: unknown },
  _now: number = Date.now()
): SecurityState {
  const id = clean(input.blockerId, 40, "blockerId");
  const blockers = state.blockers ?? [];
  const index = blockers.findIndex((blocker) => blocker.id === id);
  if (index < 0) {
    const open = blockers.filter((blocker) => blocker.status === "open").map((blocker) => blocker.id).join(", ") || "none";
    throw new Error(`Unknown blocker id '${id}'. Open blockers: ${open}.`);
  }
  if (blockers[index].status !== "open") {
    throw new Error(`Blocker ${id} is already ${blockers[index].status}.`);
  }
  const resolution = clean(input.resolution, 300, "resolution");
  return {
    ...state,
    blockers: blockers.map((blocker, position) =>
      position === index ? { ...blocker, status: "resolved" as const, resolution } : blocker
    ),
  };
}

export function applySubstitute(
  state: SecurityState,
  input: { originally?: unknown; instead?: unknown; sameHypothesis?: unknown; reason?: unknown },
  now: number = Date.now()
): SecurityState {
  if (input.sameHypothesis !== true) {
    throw new Error("substitute records same-hypothesis alternatives only. When the alternative tests a weaker or different hypothesis, costs more, or blocks the stage gate, call raise_blocker and ask the operator instead.");
  }
  const substitutes = [...(state.substitutes ?? [])];
  if (substitutes.length >= MAX_SUBSTITUTES) throw new Error(`security state accepts at most ${MAX_SUBSTITUTES} substitutions.`);
  const substitution: Substitution = {
    id: nextNumberedId(substitutes, "SUB"),
    stage: state.stage ?? "scope",
    originally: clean(input.originally, 300, "originally"),
    instead: clean(input.instead, 300, "instead"),
    sameHypothesis: true,
    reason: clean(input.reason, 300, "reason"),
    createdAt: now,
  };
  substitutes.push(substitution);
  return { ...state, substitutes };
}

export function applyAddFingerprint(
  state: SecurityState,
  input: { fingerprintKey?: unknown; fingerprintValue?: unknown; confidence?: unknown; source?: unknown },
  _now: number = Date.now()
): SecurityState {
  const key = String(input.fingerprintKey ?? "").trim().toLowerCase();
  if (!(FINGERPRINT_KEYS as readonly string[]).includes(key)) {
    throw new Error(`fingerprintKey must be one of: ${FINGERPRINT_KEYS.join(", ")}.`);
  }
  const value = clean(input.fingerprintValue, 120, "fingerprintValue");
  const confidenceRaw = String(input.confidence ?? "medium").trim().toLowerCase();
  if (!(FINGERPRINT_CONFIDENCE as readonly string[]).includes(confidenceRaw)) {
    throw new Error(`confidence must be one of: ${FINGERPRINT_CONFIDENCE.join(", ")}.`);
  }
  const confidence = confidenceRaw as FingerprintFact["confidence"];
  const source = input.source !== undefined && String(input.source).trim() ? clean(input.source, 60, "source") : "security_state";
  const facts = [...(state.fingerprintFacts ?? [])];
  const existing = facts.findIndex((fact) => fact.key === key && fact.value.toLowerCase() === value.toLowerCase());
  if (existing >= 0) {
    facts[existing] = { ...facts[existing], confidence, source };
  } else {
    if (facts.length >= MAX_FINGERPRINT_FACTS) throw new Error(`security state accepts at most ${MAX_FINGERPRINT_FACTS} fingerprint facts.`);
    facts.push({ key: key as FingerprintFact["key"], value, source, confidence });
  }
  return { ...state, fingerprintFacts: facts };
}

export function createSecurityStateTool(onState?: (state: SecurityState) => void): ToolDefinition {
  return {
    name: "security_state",
    description:
      "Durable security test ledger and campaign plan for the current engagement. Read or update the objective, coverage, next steps, test cases, findings, stage checklist, blockers, substitutions and fingerprint facts, and advance stages. Use this after each meaningful test so the investigation survives compaction. Every write appends a checkpoint to the campaign log. Never store credentials or raw secrets.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "read, set_objective, add_coverage, add_next_steps, retire_next_steps, upsert_case, update_case, add_findings, update_finding, read_findings, update_checklist, advance_stage, skip_stage, raise_blocker, resolve_blocker, substitute, add_fingerprint, or record_milestone.",
          enum: [
            "read", "set_objective", "add_coverage", "add_next_steps", "retire_next_steps",
            "upsert_case", "update_case", "add_findings", "update_finding", "read_findings",
            "update_checklist", "advance_stage", "skip_stage", "raise_blocker", "resolve_blocker",
            "substitute", "add_fingerprint", "record_milestone",
          ],
        },
        milestoneKind: { type: "string", description: "Milestone event kind for record_milestone: assets found, surface mapped, or evidence added.", enum: [...MILESTONE_KINDS] },
        itemId: { type: "string", description: "Checklist item id for update_checklist, e.g. 'enumerate:dns' (or 'dns' for the current stage)." },
        reason: { type: "string", description: "Why: required for skip_stage and when skipping or blocking a checklist item; substitution reason." },
        targetStage: { type: "string", description: "Optional explicit next stage for advance_stage; must be the stage after the current one.", enum: [...STAGE_IDS] },
        blockerId: { type: "string", description: "Existing blocker id for resolve_blocker." },
        blockerClass: { type: "string", description: "capability, credential, scope, decision, or evidence for raise_blocker.", enum: [...BLOCKER_CLASSES] },
        summary: { type: "string", description: "One-line blocker summary for raise_blocker." },
        wanted: { type: "string", description: "What is needed from the operator for raise_blocker." },
        alternative: { type: "string", description: "Alternative considered and why it is worse, for raise_blocker." },
        gatesStage: { type: "boolean", description: "True when the blocker prevents the current stage from exiting, for raise_blocker." },
        resolution: { type: "string", description: "How the blocker was cleared, for resolve_blocker." },
        originally: { type: "string", description: "Original preferred action, for substitute." },
        instead: { type: "string", description: "Same-hypothesis alternative actually taken, for substitute." },
        sameHypothesis: { type: "boolean", description: "For substitute this must be true; a weaker or different hypothesis needs raise_blocker instead." },
        fingerprintKey: { type: "string", description: "Fact kind for add_fingerprint: server, framework, cookie, language, waf, tls, body, or header.", enum: [...FINGERPRINT_KEYS] },
        fingerprintValue: { type: "string", description: "Observed value for add_fingerprint." },
        confidence: { type: "string", description: "low, medium, or high for add_fingerprint.", enum: [...FINGERPRINT_CONFIDENCE] },
        source: { type: "string", description: "Optional observation source for add_fingerprint (e.g. http_probe, header)." },
        objective: { type: "string", description: "Engagement objective for set_objective." },
        items: { type: "array", items: { type: "string" }, description: "Coverage or next-step items for add_coverage/add_next_steps/retire_next_steps." },
        caseId: { type: "string", description: "Existing case id for update_case." },
        findingId: { type: "string", description: "Existing finding id for update_finding." },
        rationale: { type: "string", description: "Evidence-based reasoning for the finding state." },
        hypothesis: { type: "string", description: "Test hypothesis." },
        asset: { type: "string", description: "Target asset." },
        method: { type: "string", description: "HTTP method or operation." },
        path: { type: "string", description: "Path or operation detail." },
        identity: { type: "string", description: "Role label, never credentials." },
        expected: { type: "string", description: "Expected result." },
        observed: { type: "string", description: "Observed result." },
        status: {
          type: "string",
          description: "planned, running, confirmed, rejected, or blocked for cases; finding state for update_finding; todo, running, done, blocked, or skipped for update_checklist.",
          enum: [...new Set([...SECURITY_CASE_STATUSES, ...SECURITY_FINDING_STATUSES, ...CHECKLIST_STATES])],
        },
        evidenceRefs: { type: "array", items: { type: "string" }, description: "Redacted evidence references or file paths." },
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Finding title." },
              severity: {
                type: "string",
                description: "Info, low, medium, high, or critical.",
                enum: ["info", "low", "medium", "high", "critical"],
              },
              evidenceRefs: {
                type: "array",
                items: { type: "string" },
                description: "Redacted evidence references or file paths.",
              },
              status: {
                type: "string",
                description: "candidate, needs-validation, confirmed, rejected, inconclusive, remediated, or retest-passed.",
                enum: [...SECURITY_FINDING_STATUSES],
              },
              rationale: { type: "string", description: "Evidence-based rationale; required to confirm or verify remediation." },
            },
            required: ["title"],
          },
          description: "Finding to add to the security state.",
        },
        readFindings: {
          type: "boolean",
          description: "Whether to include findings in the output.",
        },
      },
      required: ["action"],
    },
    execute: async (args, cwd = process.cwd()) => {
      try {
        const armed = await loadArmedEngagement(cwd);
        const engagement = armed.engagement;
        if (!engagement) {
          return `Error: ${armed.reason}. Call arm_engagement with the target to establish scope (an old workspace engagement is not adopted automatically).`;
        }
        setSecurityStateSecretPolicy(engagement.autonomy === "unrestricted");
        let state = await loadSecurityState(engagement.id, cwd);
        const before = state;
        const nowDate = new Date();
        const nowMs = nowDate.getTime();
        let mutationSummary = "";
        let milestoneEvent: { kind: CampaignEventKind; summary: string; refs: string[] } | undefined;
        const action = String(args.action ?? "").trim();
        if (action === "read") {
          onState?.(state);
          return { output: formatSecurityStateBlock(state, true), metadata: { revision: state.revision, cases: state.cases.length, findings: state.findings.length } };
        }
        if (action === "set_objective") {
          state = updateSecurityState(state, { objective: String(args.objective ?? "") });
        } else if (action === "add_coverage") {
          state = updateSecurityState(state, { addCoverage: arrayArg(args.items, "items") });
        } else if (action === "add_next_steps") {
          state = updateSecurityState(state, { addNextSteps: arrayArg(args.items, "items") });
        } else if (action === "retire_next_steps") {
          state = updateSecurityState(state, { retireNextSteps: arrayArg(args.items, "items") });
        } else if (action === "upsert_case") {
          state = updateSecurityState(state, {
            case: {
              id: typeof args.caseId === "string" ? args.caseId : undefined,
              hypothesis: String(args.hypothesis ?? ""),
              asset: String(args.asset ?? ""),
              method: typeof args.method === "string" ? args.method : undefined,
              path: typeof args.path === "string" ? args.path : undefined,
              identity: typeof args.identity === "string" ? args.identity : undefined,
              expected: typeof args.expected === "string" ? args.expected : undefined,
              observed: typeof args.observed === "string" ? args.observed : undefined,
              status: typeof args.status === "string" ? status(args.status) : undefined,
              evidenceRefs: Array.isArray(args.evidenceRefs) ? arrayArg(args.evidenceRefs, "evidenceRefs") : undefined,
            },
          });
        } else if (action === "update_case") {
          if (typeof args.caseId !== "string" || !args.caseId.trim()) throw new Error("caseId is required for update_case.");
          const existing = state.cases.find((item) => item.id === args.caseId);
          if (!existing) throw new Error(`Unknown caseId: ${args.caseId}.`);
          state = updateSecurityState(state, {
            case: {
              id: existing.id,
              hypothesis: typeof args.hypothesis === "string" ? args.hypothesis : existing.hypothesis,
              asset: typeof args.asset === "string" ? args.asset : existing.asset,
              method: typeof args.method === "string" ? args.method : existing.method,
              path: typeof args.path === "string" ? args.path : existing.path,
              identity: typeof args.identity === "string" ? args.identity : existing.identity,
              expected: typeof args.expected === "string" ? args.expected : existing.expected,
              observed: typeof args.observed === "string" ? args.observed : existing.observed,
              status: typeof args.status === "string" ? status(args.status) : existing.status,
              evidenceRefs: Array.isArray(args.evidenceRefs) ? arrayArg(args.evidenceRefs, "evidenceRefs") : existing.evidenceRefs,
            },
          });
        } else if (action === "add_findings") {
          if (!Array.isArray(args.findings) || args.findings.length === 0) throw new Error("findings must be a non-empty array.");
          const validFindings = args.findings.filter((f): f is Record<string, any> =>
            !!f && typeof f === "object" && !Array.isArray(f) && typeof f.title === "string" && f.title.trim().length > 0
          ).map(f => ({
            title: f.title.trim(),
            severity: typeof f.severity === "string" ? f.severity : undefined,
            evidenceRefs: Array.isArray(f.evidenceRefs) ? arrayArg(f.evidenceRefs, "finding evidenceRefs") : [],
            rationale: typeof f.rationale === "string" ? f.rationale : "",
            status: typeof f.status === "string" ? f.status : "candidate",
          }));
          if (validFindings.length === 0) throw new Error("At least one finding must have a non-empty title.");
          state = updateSecurityState(state, { addFindings: validFindings });
        } else if (action === "update_finding") {
          if (typeof args.findingId !== "string" || !args.findingId.trim()) throw new Error("findingId is required for update_finding.");
          if (typeof args.status !== "string") throw new Error("status is required for update_finding.");
          state = updateSecurityState(state, {
            updateFinding: {
              id: args.findingId,
              status: args.status,
              evidenceRefs: Array.isArray(args.evidenceRefs) ? arrayArg(args.evidenceRefs, "finding evidenceRefs") : undefined,
              rationale: typeof args.rationale === "string" ? args.rationale : undefined,
            },
          });
        } else if (action === "read_findings") {
          return { output: formatSecurityStateBlock(state, true), metadata: { revision: state.revision, cases: state.cases.length, findings: state.findings.length } };
        } else if (action === "update_checklist") {
          const next = applyChecklistUpdate(state, { itemId: args.itemId, status: args.status, reason: args.reason, refs: args.evidenceRefs }, nowMs);
          mutationSummary = `checklist ${String(args.itemId ?? "")} → ${String(args.status ?? "")}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "advance_stage") {
          const events = await readCampaignLog(cwd, engagement.id, { limit: 300 }).catch(() => []);
          const next = applyAdvanceStage(state, { events, to: args.targetStage, now: nowMs });
          mutationSummary = `advanced to ${stageDef(next.stage).name}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "skip_stage") {
          const next = applySkipStage(state, { reason: args.reason, now: nowMs });
          mutationSummary = `skipped ${stageDef(before.stage ?? "scope").name} → ${stageDef(next.stage).name}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "raise_blocker") {
          const next = applyRaiseBlocker(state, {
            blockerClass: args.blockerClass,
            summary: args.summary,
            wanted: args.wanted,
            alternative: args.alternative,
            gatesStage: args.gatesStage,
          }, nowMs);
          const raised = next.blockers[next.blockers.length - 1];
          mutationSummary = `blocker ${raised?.id ?? ""} [${String(args.blockerClass ?? "")}${args.gatesStage === true ? ", gates stage" : ""}]: ${String(args.summary ?? "")}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "resolve_blocker") {
          const next = applyResolveBlocker(state, { blockerId: args.blockerId, resolution: args.resolution }, nowMs);
          mutationSummary = `resolved ${String(args.blockerId ?? "")}: ${String(args.resolution ?? "")}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "substitute") {
          const next = applySubstitute(state, {
            originally: args.originally,
            instead: args.instead,
            sameHypothesis: args.sameHypothesis,
            reason: args.reason,
          }, nowMs);
          mutationSummary = `substitute ${String(args.instead ?? "")}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "add_fingerprint") {
          const next = applyAddFingerprint(state, {
            fingerprintKey: args.fingerprintKey,
            fingerprintValue: args.fingerprintValue,
            confidence: args.confidence,
            source: args.source,
          }, nowMs);
          mutationSummary = `fingerprint ${String(args.fingerprintKey ?? "")}=${String(args.fingerprintValue ?? "")}`;
          state = withRevision(before, next, nowDate);
        } else if (action === "record_milestone") {
          const rawKind = String(args.milestoneKind ?? "").trim();
          if (!(MILESTONE_KINDS as readonly string[]).includes(rawKind)) {
            throw new Error(`milestoneKind must be one of: ${MILESTONE_KINDS.join(", ")}.`);
          }
          const summary = clean(args.summary, 300, "summary");
          const refs = Array.isArray(args.evidenceRefs) ? args.evidenceRefs.map((ref) => clean(ref, MAX_REF, "evidenceRefs")) : [];
          milestoneEvent = { kind: rawKind as CampaignEventKind, summary, refs };
          mutationSummary = `${rawKind}: ${summary}`;
          state = withRevision(before, { ...state }, nowDate);
        } else {
          throw new Error(`Unknown action: ${action}.`);
        }
        const filePath = await saveSecurityState(state, cwd, state.revision - 1);
        try {
          if (milestoneEvent) {
            await appendCampaignEvent(cwd, engagement.id, {
              rev: state.revision,
              ts: nowMs,
              kind: milestoneEvent.kind,
              stage: state.stage ?? "scope",
              summary: milestoneEvent.summary,
              refs: milestoneEvent.refs,
            });
          } else {
            const ids = [args.caseId, args.findingId].filter((id) => typeof id === "string" && id.trim()).map(String);
            const summary = mutationSummary || [action, ...ids].join(" ");
            const events = deriveCampaignEvents(before, state, { action: summary });
            for (const event of events) {
              await appendCampaignEvent(cwd, engagement.id, { ...event, rev: state.revision, ts: nowMs });
            }
          }
        } catch {
          // Checkpoint logging must never fail a successful ledger write.
        }
        /* Notify after the checkpoint append so listeners reading the log see the new events. */
        onState?.(state);
        let ledgerNote = "";
        let ledgerSynced: number | undefined;
        let ledgerError: string | undefined;
        try {
          const synced = await syncCasesToLedger(state, cwd);
          ledgerSynced = synced.synced;
          ledgerNote = `\nledger: synced ${synced.synced} case intent(s)`;
        } catch (ledgerFailure) {
          ledgerError = formatError(ledgerFailure);
          ledgerNote = `\nledger sync failed: ${ledgerError}`;
        }
        const checkpointNote = milestoneEvent ? `\ncheckpoint recorded: ${milestoneEvent.kind} — ${milestoneEvent.summary}` : "";
        return {
          output: `${formatSecurityStateBlock(state, true)}\nstate file: ${path.relative(cwd, filePath)}${checkpointNote}${ledgerNote}`,
          metadata: { revision: state.revision, cases: state.cases.length, findings: state.findings.length, evidenceRefs: state.cases.reduce((sum, item) => sum + item.evidenceRefs.length, 0), ...(ledgerSynced !== undefined ? { ledgerSynced } : {}), ...(ledgerError ? { ledgerError } : {}) },
        };
      } catch (error) {
        return `Error: ${formatError(error)}`;
      }
    },
  };
}

/**
 * Renders the ledger as a finished report (Markdown, SARIF, or JSON).
 * Findings are deduplicated before rendering; with `outputPath`, the chosen
 * format is written inside the workspace (0600) and only its path + SHA-256
 * are returned. Registration in attack mode happens where the other
 * security tools are composed.
 */
export function createSecurityReportTool(): ToolDefinition {
  return {
    name: "security_report",
    description:
      "Render the durable security ledger as a report. Formats: markdown (human/program-ready), sarif (2.1.0 for code-scanning pipelines), or json (structured). Confirmed findings are reported as results; candidates are labelled unconfirmed. Optionally writes the report to a workspace-relative outputPath.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        format: {
          type: "string",
          enum: ["markdown", "sarif", "json"],
          description: "Report format to render (default markdown).",
        },
        outputPath: {
          type: "string",
          maxLength: 512,
          description: "Optional workspace-relative path to write the report to (mode 0600).",
        },
      },
      required: [],
    },
    execute: async (args, cwd = process.cwd()) => {
      try {
        const armed = await loadArmedEngagement(cwd);
        const engagement = armed.engagement;
        if (!engagement) {
          return `Error: ${armed.reason}. Arm the engagement for this session before generating a report.`;
        }
        const formatValue = String(args.format ?? "markdown").trim().toLowerCase();
        if (formatValue !== "markdown" && formatValue !== "sarif" && formatValue !== "json") {
          return `Error: format must be markdown, sarif, or json.`;
        }
        const format = formatValue as ReportFormat;
        const state = await loadSecurityState(engagement.id, cwd);
        const report = buildSecurityReport(state);
        const rendered = report[format];
        const sha256 = createHash("sha256").update(rendered).digest("hex");
        const metadata = { format, sha256, findings: state.findings.length };
        const outputPath = typeof args.outputPath === "string" ? args.outputPath.trim() : "";
        if (outputPath) {
          if (outputPath.includes("\0")) return "Error: outputPath contains a NUL byte.";
          const absolute = path.resolve(cwd, outputPath);
          const relative = path.relative(cwd, absolute);
          if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
            return "Error: outputPath must be inside the workspace.";
          }
          await fs.mkdir(path.dirname(absolute), { recursive: true });
          await fs.writeFile(absolute, rendered, { encoding: "utf8", mode: 0o600 });
          await fs.chmod(absolute, 0o600);
          return { output: `Report (${format}) written to ${relative} — ${rendered.length} bytes, sha256 ${sha256}`, metadata };
        }
        return { output: rendered, metadata };
      } catch (error) {
        return `Error: ${formatError(error)}`;
      }
    },
  };
}
