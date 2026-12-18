import fs from "node:fs/promises";
import path from "node:path";
import {
  CAMPAIGN_EVENT_KINDS,
  isStageId,
  type CampaignEvent,
  type CampaignEventInput,
  type CampaignEventKind,
  type StageId,
} from "./types";
import { sanitizeData, sanitizeText } from "./sanitize";

/**
 * Append-only campaign log: one JSON object per line, 0600, under
 * `.morpheus/security-logs/<engagementId>.jsonl` inside the workspace.
 *
 * Every durable change to the security ledger appends here, which gives the
 * operator a timeline of what the model actually accomplished (checkpoints)
 * and lets the prompt carry a compact digest instead of a full history.
 */

export const CAMPAIGN_LOG_DIR = path.join(".morpheus", "security-logs");
const MAX_SUMMARY = 200;
const MAX_REFS = 20;
const MAX_REF = 200;
const MAX_READ_EVENTS = 5000;

export function campaignLogPath(cwd: string, engagementId: string): string {
  return path.resolve(cwd, CAMPAIGN_LOG_DIR, `${encodeURIComponent(engagementId)}.jsonl`);
}

/** Build a bounded, secret-safe event record from untrusted input. */
export function normalizeCampaignEvent(input: CampaignEventInput, now: number = Date.now()): CampaignEvent {
  const summary = sanitizeText(input.summary, MAX_SUMMARY) || input.kind;
  const refs = [...new Set((input.refs ?? []).map((ref) => sanitizeText(ref, MAX_REF)).filter(Boolean))].slice(0, MAX_REFS);
  const data = sanitizeData(input.data);
  const event: CampaignEvent = {
    rev: Number.isFinite(input.rev) && Number(input.rev) >= 0 ? Math.trunc(Number(input.rev)) : 0,
    ts: Number.isFinite(input.ts) ? Math.trunc(Number(input.ts)) : now,
    kind: input.kind,
    stage: input.stage,
    summary,
    refs,
  };
  if (data && Object.keys(data).length > 0) event.data = data;
  return event;
}

export async function appendCampaignEvent(
  cwd: string,
  engagementId: string,
  input: CampaignEventInput
): Promise<CampaignEvent> {
  const event = normalizeCampaignEvent(input);
  const file = campaignLogPath(cwd, engagementId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.appendFile(file, `${JSON.stringify(event)}\n`, { encoding: "utf8", mode: 0o600 });
  // Best effort: Windows ignores POSIX mode bits, and that is fine.
  await fs.chmod(file, 0o600).catch(() => {});
  return event;
}

export interface ReadCampaignLogOptions {
  /** Only events at or after this epoch-ms timestamp. */
  since?: number;
  stage?: StageId;
  kind?: CampaignEventKind;
  /** Keep only the most recent `limit` matching events (chronological order preserved). */
  limit?: number;
}

function parseEventLine(line: string): CampaignEvent | null {
  if (!line.trim()) return null;
  try {
    const raw = JSON.parse(line) as Record<string, unknown>;
    if (typeof raw.ts !== "number" || typeof raw.summary !== "string") return null;
    if (typeof raw.kind !== "string" || !(CAMPAIGN_EVENT_KINDS as readonly string[]).includes(raw.kind)) return null;
    if (!isStageId(raw.stage)) return null;
    const event: CampaignEvent = {
      rev: typeof raw.rev === "number" && Number.isFinite(raw.rev) ? raw.rev : 0,
      ts: raw.ts,
      kind: raw.kind as CampaignEventKind,
      stage: raw.stage,
      summary: raw.summary,
      refs: Array.isArray(raw.refs) ? raw.refs.filter((ref): ref is string => typeof ref === "string") : [],
    };
    if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) {
      event.data = raw.data as Record<string, unknown>;
    }
    return event;
  } catch {
    // A torn or corrupt line must not take the whole history down.
    return null;
  }
}

export async function readCampaignLog(
  cwd: string,
  engagementId: string,
  options: ReadCampaignLogOptions = {}
): Promise<CampaignEvent[]> {
  let raw: string;
  try {
    raw = await fs.readFile(campaignLogPath(cwd, engagementId), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let events: CampaignEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const event = parseEventLine(line);
    if (event) events.push(event);
  }
  if (options.since !== undefined) events = events.filter((event) => event.ts >= options.since!);
  if (options.stage) events = events.filter((event) => event.stage === options.stage);
  if (options.kind) events = events.filter((event) => event.kind === options.kind);
  if (events.length > MAX_READ_EVENTS) events = events.slice(-MAX_READ_EVENTS);
  if (options.limit !== undefined && options.limit >= 0) events = events.slice(-options.limit);
  return events;
}
