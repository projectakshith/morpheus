import React from "react";
import { Box, Text } from "ink";
import type { Thread } from "../types";
import { theme } from "../theme";
import { glyphs } from "../glyphs";
import { cellWidth, truncateCells } from "../../display/cells";
import { getProgram, programTelemetry, type ProgramRunRecord } from "../../core/programs";
import { formatTokens } from "./ui/kit";

export type SubagentStatus = "running" | "completed" | "failed" | "partial";

export interface SubagentCard {
  id: string;
  icon: string;
  name: string;
  role: string;
  task: string;
  status: SubagentStatus;
  tokens?: number;
  durationMs?: number;
  step?: number;
  maxSteps?: number;
  currentAction?: string;
  thinkingPreview?: string;
}

const ROLE_ICONS: Record<string, string> = {
  explore: glyphs.search || "⌕",
  review: "◎",
  implement: glyphs.fileEdit || "✎",
};

function iconForWorker(program?: string, role?: string): string {
  if (program) {
    const prog = getProgram(program);
    if (prog) return prog.icon;
  }
  if (role && ROLE_ICONS[role]) return ROLE_ICONS[role];
  return "◈";
}

function parseAssignmentStatuses(output?: string): Array<{ status: SubagentStatus; tokens?: number }> {
  if (!output) return [];
  const blocks = output.split(/(?=^## Assignment \d+)/m).filter((b) => b.startsWith("## Assignment "));
  return blocks.map((block) => {
    const statusMatch = block.match(/^Status:\s*(completed|failed|cancelled|partial)/m);
    const usageMatch = block.match(/^usage:\s*(\d+)\s+tokens/m);
    const raw = statusMatch?.[1];
    const status: SubagentStatus =
      raw === "completed" ? "completed"
      : raw === "failed" || raw === "cancelled" ? "failed"
      : raw === "partial" ? "partial"
      : "completed";
    const tokens = usageMatch ? Number(usageMatch[1]) : undefined;
    return { status, tokens };
  });
}

/**
 * Builds glanceable per-worker cards from thread `delegate_tasks` steps,
 * enriched with live `programTelemetry` and parsed assignment outcomes.
 */
export function extractSubagentCards(
  thread?: Thread,
  telemetryRuns: ProgramRunRecord[] = programTelemetry.getRuns()
): SubagentCard[] {
  if (!thread) return [];
  const items: SubagentCard[] = [];

  for (const step of thread.steps) {
    if (step.type !== "tool" || step.name !== "delegate_tasks") continue;
    const rawTasks = Array.isArray(step.args?.tasks) ? step.args.tasks : [];
    const parsedAssignments = parseAssignmentStatuses(step.output);

    if (rawTasks.length === 0) {
      items.push({
        id: step.id,
        icon: "◈",
        name: "Worker",
        role: "task",
        task: "delegated task",
        status: step.isRunning ? "running" : step.isError ? "failed" : "completed",
      });
      continue;
    }

    rawTasks.forEach((entry, idx) => {
      const obj = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const program = typeof obj.program === "string" ? obj.program : "";
      const prog = program ? getProgram(program) : undefined;
      const role = typeof obj.role === "string" ? obj.role : (prog?.role ?? "worker");
      const name = prog?.callsign ?? (program || (role === "explore" ? "Scout" : role === "review" ? "Reviewer" : role === "implement" ? "Builder" : "Worker"));
      const task = typeof obj.task === "string" ? obj.task.replace(/\s+/g, " ").trim() : "";

      const telemetryMatch = telemetryRuns.find(
        (r) => r.task === task && (!program || r.programId === prog?.id)
      );
      const parsed = parsedAssignments[idx];

      let status: SubagentStatus;
      if (telemetryMatch) {
        status = telemetryMatch.status;
      } else if (step.isRunning) {
        status = parsed?.status ?? "running";
      } else if (parsed) {
        status = parsed.status;
      } else {
        status = step.isError ? "failed" : "completed";
      }

      items.push({
        id: `${step.id}_${idx}`,
        icon: iconForWorker(program, role),
        name,
        role,
        task: task || "delegated task",
        status,
        tokens: telemetryMatch?.tokensUsed ?? parsed?.tokens,
        durationMs: telemetryMatch?.durationMs,
        step: telemetryMatch?.step,
        maxSteps: telemetryMatch?.maxSteps,
        currentAction: telemetryMatch?.currentAction,
        thinkingPreview: telemetryMatch?.thinkingPreview,
      });
    });
  }

  return items.slice(-4);
}

function statusMeta(status: SubagentStatus, tokens?: number, durationMs?: number): {
  glyph: string;
  color: string;
  badge: string;
} {
  if (status === "running") {
    return { glyph: "●", color: theme.accentBright, badge: "live" };
  }
  if (status === "failed") {
    return { glyph: "✕", color: theme.error, badge: "err" };
  }
  const detail = tokens && tokens > 0
    ? formatTokens(tokens)
    : durationMs && durationMs > 0
      ? `${(durationMs / 1000).toFixed(1)}s`
      : "done";
  if (status === "partial") {
    return { glyph: "◐", color: theme.warning, badge: detail };
  }
  return { glyph: "✓", color: theme.success, badge: detail };
}

export interface SubagentPanelProps {
  width: number;
  threads: Thread[];
  compact?: boolean;
}

export function SubagentPanel({ width, threads, compact = false }: SubagentPanelProps) {
  const latestThread = threads[threads.length - 1];
  const cards = extractSubagentCards(latestThread);
  const activeCount = cards.filter((c) => c.status === "running").length;

  return (
    <>
      <Box height={1} width={width} justifyContent="space-between" overflow="hidden">
        <Text color={theme.muted}>SUBAGENTS</Text>
        {cards.length > 0 ? (
          <Text color={activeCount > 0 ? theme.accentBright : theme.muted}>
            {activeCount > 0 ? `${activeCount} active` : `${cards.length} done`}
          </Text>
        ) : null}
      </Box>

      {cards.length === 0 ? (
        <Box height={1} width={width} overflow="hidden">
          <Text color={theme.muted}>none active</Text>
        </Box>
      ) : (
        cards.map((sa, index) => {
          const meta = statusMeta(sa.status, sa.tokens, sa.durationMs);
          const bar = sa.status === "running" ? "┃" : "│";

          if (compact) {
            const left = `${bar} ${sa.icon} ${sa.name}`;
            const right = `${meta.glyph} ${meta.badge}`;
            const descRoom = Math.max(0, width - cellWidth(left) - cellWidth(right) - 2);
            const desc = descRoom > 4 ? ` · ${truncateCells(sa.task, descRoom - 3)}` : "";
            const pad = Math.max(1, width - cellWidth(left) - cellWidth(desc) - cellWidth(right));
            return (
              <Box key={sa.id} height={1} width={width} overflow="hidden">
                <Text color={meta.color}>{bar} </Text>
                <Text color={meta.color}>{sa.icon} </Text>
                <Text color={theme.text} bold={sa.status === "running"}>{sa.name}</Text>
                {desc ? <Text color={theme.muted}>{desc}</Text> : null}
                <Text>{" ".repeat(pad)}</Text>
                <Text color={meta.color}>{right}</Text>
              </Box>
            );
          }

          const right = `${meta.glyph} ${meta.badge}`;
          const stepTag = sa.status === "running" && sa.step
            ? ` s${sa.step}${sa.maxSteps ? `/${sa.maxSteps}` : ""}`
            : "";
          const roleTag = stepTag || (sa.role ? ` (${sa.role})` : "");
          const nameMax = Math.max(6, width - cellWidth(right) - cellWidth(roleTag) - 5);
          const nameText = truncateCells(sa.name, nameMax);
          const leftUsed = 4 + cellWidth(nameText) + cellWidth(roleTag);
          const pad = Math.max(1, width - leftUsed - cellWidth(right));
          const liveSummary = sa.status === "running"
            ? (sa.currentAction
              ? `▸ ${sa.currentAction}`
              : sa.thinkingPreview
                ? `◌ ${sa.thinkingPreview}`
                : sa.task)
            : sa.task;
          const taskText = truncateCells(liveSummary, Math.max(6, width - 3));

          return (
            <React.Fragment key={sa.id}>
              {index > 0 ? (
                <Box height={1} width={width} overflow="hidden">
                  <Text color={theme.borderSubtle}>{"  " + "·".repeat(Math.max(4, width - 2))}</Text>
                </Box>
              ) : null}
              <Box height={1} width={width} overflow="hidden">
                <Text color={meta.color}>{bar} </Text>
                <Text color={meta.color}>{sa.icon} </Text>
                <Text color={theme.text} bold={sa.status === "running"}>{nameText}</Text>
                {roleTag ? <Text color={theme.muted}>{roleTag}</Text> : null}
                <Text>{" ".repeat(pad)}</Text>
                <Text color={meta.color}>{right}</Text>
              </Box>
              <Box height={1} width={width} overflow="hidden">
                <Text color={meta.color}>{bar} </Text>
                <Text color={sa.status === "running" ? theme.secondary : theme.muted}>{taskText}</Text>
              </Box>
            </React.Fragment>
          );
        })
      )}
    </>
  );
}
