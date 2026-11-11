import fs from "node:fs/promises";
import path from "node:path";
import { SESSIONS_DIR } from "./session";
import type { MorpheusEvent } from "../protocol/types";

/** Durable, content-minimized lifecycle record. Prompts, arguments, reasoning, and tool output stay in the session snapshot. */
export interface SessionJournalEntry {
  schemaVersion: 1;
  sessionId: string;
  seq: number;
  ts: number;
  type: string;
  threadId?: string;
  stepId?: string;
  callId?: string;
  requestId?: string;
  tool?: string;
  model?: string;
  step?: number;
  durationMs?: number;
  outputBytes?: number;
  outcome?: string;
  stopReason?: string;
  decision?: string;
  isError?: boolean;
}

const JOURNALED_TYPES = new Set([
  "turn.queued",
  "turn.started",
  "step.started",
  "tool.started",
  "tool.finished",
  "permission.requested",
  "permission.resolved",
  "turn.finished",
]);

function safeSessionId(sessionId: string): string {
  return sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
}

export function toSessionJournalEntry(event: MorpheusEvent): SessionJournalEntry | null {
  if (!JOURNALED_TYPES.has(event.type)) return null;
  const entry: SessionJournalEntry = {
    schemaVersion: 1,
    sessionId: event.sessionId,
    seq: event.seq,
    ts: event.ts,
    type: event.type,
  };
  if ("threadId" in event) entry.threadId = event.threadId;
  if ("stepId" in event) entry.stepId = event.stepId;
  if ("callId" in event && event.callId) entry.callId = event.callId;
  if ("requestId" in event) entry.requestId = event.requestId;
  if (event.type === "tool.started") entry.tool = event.name;
  if (event.type === "turn.started") entry.model = event.model;
  if (event.type === "step.started") entry.step = event.step;
  if (event.type === "permission.requested") entry.tool = event.tool;
  if (event.type === "turn.finished") {
    entry.outcome = event.outcome;
    if (event.stopReason) entry.stopReason = event.stopReason;
  }
  if (event.type === "permission.resolved") entry.decision = event.decision;
  if (event.type === "tool.finished") {
    entry.isError = event.isError;
    if (event.name) entry.tool = event.name;
    if (event.durationMs !== undefined) entry.durationMs = event.durationMs;
    if (event.outputBytes !== undefined) entry.outputBytes = event.outputBytes;
  }
  return entry;
}

export function sessionJournalPath(sessionId: string): string {
  return path.join(SESSIONS_DIR, `${safeSessionId(sessionId)}.events.jsonl`);
}

export async function appendSessionJournalEntry(entry: SessionJournalEntry): Promise<void> {
  await fs.mkdir(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  await fs.appendFile(sessionJournalPath(entry.sessionId), `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
}

/** Read the last complete record so the session sequence continues after a process restart. */
export async function readSessionJournalSequence(sessionId: string): Promise<number> {
  try {
    const handle = await fs.open(sessionJournalPath(sessionId), "r");
    try {
      const stat = await handle.stat();
      if (!stat.size) return 0;
      const length = Math.min(stat.size, 8192);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, stat.size - length);
      const lines = buffer.toString("utf8").split("\n").filter(Boolean);
      for (let index = lines.length - 1; index >= 0; index--) {
        try {
          const record = JSON.parse(lines[index]) as Partial<SessionJournalEntry>;
          if (record.schemaVersion === 1 && record.sessionId === sessionId && Number.isSafeInteger(record.seq)) {
            return record.seq as number;
          }
        } catch {
          // Ignore a torn trailing write and use the last complete record.
        }
      }
      return 0;
    } finally {
      await handle.close();
    }
  } catch {
    return 0;
  }
}
