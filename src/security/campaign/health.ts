import type { SecurityState } from "../../core/securityState";

/**
 * Ledger health: an observable measure of how well the model keeps the durable
 * security state in sync with what it actually did. It is what lets the
 * operator (and the stage gate) see "the model probed four things and never
 * wrote any of them down" instead of trusting a self-report.
 */

export const LEDGER_BEHIND_LIMIT = 3;
export const LEDGER_STALE_MS = 5 * 60_000;

/** Tools whose calls are bookkeeping/recall rather than campaign activity worth journaling. */
export const NON_ACTIVITY_TOOLS: readonly string[] = [
  "security_state",
  "field_guide",
  "campaign_log",
  "ask_questions",
  "provider_status",
  "provider_install_plan",
  "query_cve",
  "load_skill",
  "manage_task",
  "read_file",
  "list_dir",
  "grep_code",
  "outline_code",
];

export function isLedgerRelevantTool(tool: string): boolean {
  return !NON_ACTIVITY_TOOLS.includes(tool);
}

export interface LedgerHealthInput {
  state: Pick<SecurityState, "cases" | "blockers" | "stage" | "updatedAt"> & Partial<Pick<SecurityState, "checklist">>;
  now?: number;
  /** Epoch-ms of the last `security_state` write; defaults to the ledger `updatedAt`. */
  lastWriteAt?: number;
  /** Activity tool calls since the last `security_state` write. */
  probesSinceWrite?: number;
  /** Epoch-ms the current stage was entered, used to spot cases left running across a boundary. */
  stageEnteredAt?: number;
}

export interface LedgerHealth {
  behind: number;
  staleMs: number;
  stale: boolean;
  status: "ok" | "behind" | "stale";
  orphanCases: string[];
  openBlockers: number;
  blockingBlockers: number;
}

export function ledgerHealth(input: LedgerHealthInput): LedgerHealth {
  const now = input.now ?? Date.now();
  const behind = Math.max(0, Math.trunc(input.probesSinceWrite ?? 0));
  const updatedAt = Date.parse(input.state.updatedAt);
  const lastWriteAt = input.lastWriteAt
    ?? (Number.isFinite(updatedAt) ? Math.min(updatedAt, now) : now);
  const staleMs = Math.max(0, now - lastWriteAt);
  const stale = staleMs >= LEDGER_STALE_MS;
  const status: LedgerHealth["status"] = behind >= LEDGER_BEHIND_LIMIT ? "behind" : stale ? "stale" : "ok";
  const orphanCases = input.stageEnteredAt === undefined
    ? []
    : (input.state.cases ?? [])
        .filter((item) => item.status === "running")
        .filter((item) => {
          const updated = Date.parse(item.updatedAt);
          return Number.isFinite(updated) && updated < input.stageEnteredAt!;
        })
        .map((item) => item.id);
  const open = (input.state.blockers ?? []).filter((blocker) => blocker.status === "open");
  return {
    behind,
    staleMs,
    stale,
    status,
    orphanCases,
    openBlockers: open.length,
    blockingBlockers: open.filter((blocker) => blocker.gatesStage).length,
  };
}

export function formatAge(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3_600_000)}h`;
}

/** One HUD-sized line: `LEDGER ok · last write 2m` / `LEDGER 4 behind · last write 6m`. */
export function formatLedgerHealth(health: LedgerHealth): string {
  const age = formatAge(health.staleMs);
  let line: string;
  if (health.status === "behind") line = `LEDGER ${health.behind} behind · last write ${age}`;
  else if (health.status === "stale") line = `LEDGER stale ${age} · write state`;
  else line = `LEDGER ok · last write ${age}`;
  if (health.orphanCases.length) line += ` · orphan ${health.orphanCases.join(",")}`;
  return line;
}
