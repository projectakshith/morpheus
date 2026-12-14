import type { ProgramId, SubagentRole } from "./types";
import { getProgram } from "./registry";

export type ProgramRunStatus = "running" | "completed" | "failed";

export interface ProgramEventEntry {
  kind: "step" | "tool" | "thinking" | "text";
  summary: string;
  at: number;
}

export interface ProgramRunRecord {
  runId: string;
  programId: ProgramId | SubagentRole;
  callsign: string;
  icon: string;
  role: SubagentRole;
  model: string;
  task: string;
  status: ProgramRunStatus;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  tokensUsed?: number;
  outputPreview?: string;
  error?: string;
  step?: number;
  maxSteps?: number;
  currentAction?: string;
  thinkingPreview?: string;
  recentEvents?: ProgramEventEntry[];
}

export interface ProgramAggregateStats {
  programId: ProgramId;
  callsign: string;
  icon: string;
  role: SubagentRole;
  totalRuns: number;
  activeRuns: number;
  totalTokens: number;
  totalDurationMs: number;
  lastActive?: number;
}

const MAX_RECENT_EVENTS = 12;
const MAX_THINKING_CHARS = 240;

class ProgramTelemetryStore {
  private runs: ProgramRunRecord[] = [];
  private readonly maxRuns = 100;

  public recordStart(input: {
    runId: string;
    programId: ProgramId | SubagentRole;
    role: SubagentRole;
    model: string;
    task: string;
    maxSteps?: number;
  }): ProgramRunRecord {
    const prog = getProgram(input.programId);
    const defaultCallsign =
      input.role === "explore" ? "Scout" : input.role === "review" ? "Reviewer" : "Builder";
    const defaultIcon =
      input.role === "explore" ? "⌕" : input.role === "review" ? "◎" : "✎";
    const record: ProgramRunRecord = {
      runId: input.runId,
      programId: input.programId,
      callsign: prog?.callsign ?? defaultCallsign,
      icon: prog?.icon ?? defaultIcon,
      role: input.role,
      model: input.model,
      task: input.task,
      status: "running",
      startedAt: Date.now(),
      maxSteps: input.maxSteps,
      recentEvents: [],
    };

    this.runs.unshift(record);
    if (this.runs.length > this.maxRuns) {
      this.runs.pop();
    }
    return record;
  }

  public recordProgress(
    runId: string,
    update: {
      step?: number;
      maxSteps?: number;
      currentAction?: string;
      thinkingDelta?: string;
      event?: Omit<ProgramEventEntry, "at">;
    }
  ): ProgramRunRecord | undefined {
    const record = this.runs.find((r) => r.runId === runId);
    if (!record) return undefined;

    if (update.step !== undefined) record.step = update.step;
    if (update.maxSteps !== undefined) record.maxSteps = update.maxSteps;
    if (update.currentAction !== undefined) record.currentAction = update.currentAction;

    if (update.thinkingDelta) {
      const combined = `${record.thinkingPreview ?? ""}${update.thinkingDelta}`.replace(/\s+/g, " ");
      record.thinkingPreview = combined.length > MAX_THINKING_CHARS
        ? combined.slice(-MAX_THINKING_CHARS).trimStart()
        : combined.trimStart();
    }

    if (update.event) {
      const events = record.recentEvents ?? [];
      events.push({ ...update.event, at: Date.now() });
      record.recentEvents = events.slice(-MAX_RECENT_EVENTS);
    }

    return record;
  }

  public recordFinish(
    runId: string,
    result: {
      tokensUsed?: number;
      status?: "completed" | "failed";
      outputPreview?: string;
      error?: string;
    }
  ): ProgramRunRecord | undefined {
    const record = this.runs.find((r) => r.runId === runId);
    if (!record) return undefined;

    const completedAt = Date.now();
    record.completedAt = completedAt;
    record.durationMs = completedAt - record.startedAt;
    record.status = result.error ? "failed" : result.status ?? "completed";
    record.tokensUsed = result.tokensUsed ?? 0;
    record.currentAction = undefined;
    if (result.outputPreview) {
      record.outputPreview = result.outputPreview.slice(0, 300);
    }
    if (result.error) {
      record.error = result.error;
    }
    return record;
  }

  public getRuns(): ProgramRunRecord[] {
    return [...this.runs];
  }

  public getActiveRuns(): ProgramRunRecord[] {
    return this.runs.filter((r) => r.status === "running");
  }

  public getStats(): Record<ProgramId, ProgramAggregateStats> {
    const stats: Partial<Record<ProgramId, ProgramAggregateStats>> = {};

    for (const record of this.runs) {
      if (!getProgram(record.programId)) continue;
      const programId = record.programId as ProgramId;
      if (!stats[programId]) {
        stats[programId] = {
          programId,
          callsign: record.callsign,
          icon: record.icon,
          role: record.role,
          totalRuns: 0,
          activeRuns: 0,
          totalTokens: 0,
          totalDurationMs: 0,
        };
      }
      const s = stats[programId]!;
      s.totalRuns++;
      if (record.status === "running") {
        s.activeRuns++;
      }
      s.totalTokens += record.tokensUsed ?? 0;
      s.totalDurationMs += record.durationMs ?? 0;
      if (!s.lastActive || record.startedAt > s.lastActive) {
        s.lastActive = record.startedAt;
      }
    }

    return stats as Record<ProgramId, ProgramAggregateStats>;
  }

  public clear(): void {
    this.runs = [];
  }
}

export const programTelemetry = new ProgramTelemetryStore();
