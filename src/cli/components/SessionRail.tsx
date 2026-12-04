import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import type { FileEditRecord, Thread } from "../types";
import type { TokenUsage } from "../../core/types";
import { theme } from "../theme";
import { glyphs } from "../glyphs";
import { cellWidth, truncateCells } from "../../display/cells";
import { groupEditsByFile } from "./DiffModal";
import { AVAILABLE_MODELS } from "./ModelSelector";
import { formatTokens } from "./ui/kit";
import { providerOf } from "../providers";

export interface SessionRailProps {
  width: number;
  height: number;
  status: "idle" | "running" | "aborted" | "error";
  model: string;
  baseURL?: string;
  isLocal?: boolean;
  stepCount: number;
  maxSteps?: number;
  elapsedSeconds: number;
  usage?: TokenUsage;
  threads: Thread[];
  fileEdits: FileEditRecord[];
}

interface SubagentItem {
  id: string;
  label: string;
  task: string;
  running: boolean;
  failed: boolean;
}

function extractSubagents(thread?: Thread): SubagentItem[] {
  if (!thread) return [];
  const items: SubagentItem[] = [];
  for (const step of thread.steps) {
    if (step.type !== "tool" || step.name !== "delegate_tasks") continue;
    const rawTasks = Array.isArray(step.args?.tasks) ? step.args.tasks : [];
    if (rawTasks.length === 0) {
      items.push({
        id: step.id,
        label: "worker",
        task: "delegated task",
        running: Boolean(step.isRunning),
        failed: Boolean(step.isError),
      });
      continue;
    }
    rawTasks.forEach((entry, idx) => {
      const obj = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
      const program = typeof obj.program === "string" ? obj.program : "";
      const role = typeof obj.role === "string" ? obj.role : "";
      const label = program || role || "worker";
      const task = typeof obj.task === "string" ? obj.task.replace(/\s+/g, " ").trim() : "";
      items.push({
        id: `${step.id}_${idx}`,
        label,
        task,
        running: Boolean(step.isRunning),
        failed: Boolean(step.isError),
      });
    });
  }
  return items.slice(-5);
}

function parseRemainingPct(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const raw = String(value).trim().replace(/%$/, "");
  if (!raw) return null;
  const used = Number(raw);
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  return Math.max(0, Math.min(100, Math.round(100 - used)));
}

function miniResetTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();
}

export function SessionRail({
  width,
  height,
  status,
  model,
  baseURL,
  isLocal = false,
  stepCount,
  maxSteps = 25,
  elapsedSeconds,
  usage,
  threads,
  fileEdits,
}: SessionRailProps) {
  const innerW = Math.max(18, width - 3);
  const category = isLocal ? "local" : providerOf(model, AVAILABLE_MODELS);
  const provider = category === "cloud" ? "openrouter" : category;
  const [quotaDetails, setQuotaDetails] = useState<Record<string, unknown> | undefined>(undefined);

  useEffect(() => {
    if (provider === "local") {
      setQuotaDetails(undefined);
      return;
    }
    let disposed = false;
    let request: AbortController | undefined;
    const refresh = async () => {
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 4000);
      try {
        const endpoint = `${(baseURL ?? "http://127.0.0.1:8787/v1").replace(/\/$/, "").replace(/\/v1$/, "")}/v1/auth/status`;
        const response = await fetch(endpoint, { signal: request.signal });
        if (response.ok && !disposed) {
          const data = await response.json() as { providers?: Array<{ provider: string; authenticated: boolean; details?: Record<string, unknown> }> };
          const entry = data.providers?.find((p) => p.provider === provider);
          setQuotaDetails(entry?.authenticated ? entry.details : undefined);
        }
      } catch {} finally {
        clearTimeout(timeout);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    return () => {
      disposed = true;
      clearInterval(timer);
      request?.abort();
    };
  }, [baseURL, provider]);

  const isRunning = status === "running";
  const isErr = status === "error" || status === "aborted";
  const dot = isRunning ? "●" : "○";
  const dotColor = isRunning ? theme.accentBright : isErr ? theme.error : theme.muted;

  const mins = Math.floor(elapsedSeconds / 60);
  const secs = String(elapsedSeconds % 60).padStart(2, "0");

  // Current turn live steps (last 4 non-task_state tool steps)
  const latestThread = threads[threads.length - 1];
  const recentTools = latestThread
    ? latestThread.steps.filter((s) => s.type === "tool" && s.name !== "task_state").slice(-4)
    : [];
  const runningTool = latestThread?.steps.find((s) => s.type === "tool" && s.isRunning);
  const runningThink = latestThread?.steps.find((s) => s.type === "thinking" && s.isRunning);
  const runningLabel = runningTool
    ? `${runningTool.name ?? "tool"}${typeof runningTool.args?.filePath === "string" ? ` ${runningTool.args.filePath.split("/").pop()}` : ""}`
    : runningThink
    ? "reasoning"
    : isRunning
    ? "generating"
    : null;

  const subagents = extractSubagents(latestThread);
  const editedFiles = groupEditsByFile(fileEdits, process.cwd()).slice(0, 5);

  // Context & Usage + Quota bars (pinned at bottom with uniform column alignment)
  const spec = AVAILABLE_MODELS.find((m) => m.id === model || m.id === `local/${model}`);
  const capMatch = spec?.contextLimit.match(/^([\d,]+)\s+tokens/);
  const limit = capMatch ? Number(capMatch[1].replace(/,/g, "")) : usage?.contextLimit;
  const ctxTokens = usage?.peakContextTokens ?? 0;
  const ctxPct = limit ? Math.min(100, Math.round((ctxTokens / limit) * 100)) : 0;
  const ctxDetail = limit ? `${formatTokens(ctxTokens)}/${formatTokens(limit)}` : formatTokens(ctxTokens);

  const hasUsage = Boolean(usage && (usage.promptTokens > 0 || usage.completionTokens > 0));
  const sent = hasUsage ? formatTokens(usage!.promptTokens) : "0";
  const recv = hasUsage ? formatTokens(usage!.completionTokens) : "0";
  const total = hasUsage ? formatTokens(usage!.totalTokens) : "0";

  const fiveHrPct = parseRemainingPct(quotaDetails?.fiveHourUsedPercent);
  const fiveHrReset = miniResetTime(quotaDetails?.fiveHourResetsAt);
  const weeklyPct = parseRemainingPct(quotaDetails?.weeklyUsedPercent);
  const weeklyReset = miniResetTime(quotaDetails?.weeklyResetsAt);

  const divider = "─".repeat(innerW);
  // Uniform bar width across ctx, 5h, weekly so every bar & percentage aligns vertically
  const fixedBarW = Math.max(6, innerW - 21);

  const renderBarRow = (label: string, pct: number, barColor: string, detail?: string) => {
    const labelStr = label.padEnd(7); // "ctx    ", "5h     ", "weekly "
    const pctStr = `${String(pct).padStart(3)}%`;
    const filled = Math.round((pct / 100) * fixedBarW);
    const detailStr = detail ? `  ${detail}` : "";
    return (
      <Box height={1} width={innerW} overflow="hidden">
        <Text color={theme.muted}>{labelStr}</Text>
        <Text color={barColor}>{"━".repeat(filled)}</Text>
        <Text color={theme.borderSubtle}>{"─".repeat(Math.max(0, fixedBarW - filled))}</Text>
        <Text color={theme.secondary}>{` ${pctStr}`}</Text>
        {detailStr ? <Text color={theme.muted}>{truncateCells(detailStr, Math.max(0, innerW - labelStr.length - fixedBarW - pctStr.length - 1))}</Text> : null}
      </Box>
    );
  };

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      borderStyle="single"
      borderLeft={true}
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderColor={theme.borderSubtle}
      paddingX={1}
      paddingTop={1}
      overflow="hidden"
    >
      {/* Top: Currently Running */}
      <Box height={1} width={innerW} overflow="hidden">
        <Text color={theme.muted}>RUNNING</Text>
      </Box>
      <Box height={1} width={innerW} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={dotColor}>{dot} </Text>
          <Text color={isRunning ? theme.text : theme.muted} bold={isRunning}>
            {isRunning ? `step ${stepCount}/${maxSteps}` : status}
          </Text>
          <Text color={theme.muted}>{` · ${mins}:${secs}`}</Text>
        </Text>
      </Box>
      {runningLabel ? (
        <Box height={1} width={innerW} overflow="hidden">
          <Text color={theme.accentBright} wrap="truncate-end">
            {truncateCells(`  ▸ ${runningLabel}`, innerW)}
          </Text>
        </Box>
      ) : null}
      {recentTools.map((step) => {
        const sDot = step.isRunning ? "●" : step.isError ? "✕" : "✓";
        const sColor = step.isRunning ? theme.accentBright : step.isError ? theme.error : theme.muted;
        const target = typeof step.args?.filePath === "string"
          ? step.args.filePath.split("/").pop() || ""
          : typeof step.args?.pattern === "string"
          ? `"${step.args.pattern}"`
          : "";
        const text = `${step.name ?? "tool"}${target ? ` ${target}` : ""}`;
        return (
          <Box key={step.id} height={1} width={innerW} overflow="hidden">
            <Text color={sColor}>{`  ${sDot} `}</Text>
            <Text color={step.isRunning ? theme.text : theme.muted} wrap="truncate-end">
              {truncateCells(text, Math.max(6, innerW - 4))}
            </Text>
          </Box>
        );
      })}

      <Box height={1} width={innerW} overflow="hidden">
        <Text color={theme.borderSubtle}>{divider}</Text>
      </Box>

      {/* Subagents */}
      <Box height={1} width={innerW} overflow="hidden">
        <Text color={theme.muted}>SUBAGENTS</Text>
      </Box>
      {subagents.length === 0 ? (
        <Box height={1} width={innerW} overflow="hidden">
          <Text color={theme.muted}>none active</Text>
        </Box>
      ) : (
        subagents.map((sa) => {
          const saDot = sa.running ? "●" : sa.failed ? "✕" : "✓";
          const saColor = sa.running ? theme.accentBright : sa.failed ? theme.error : theme.success;
          const desc = sa.task ? ` · ${sa.task}` : "";
          return (
            <Box key={sa.id} height={1} width={innerW} overflow="hidden">
              <Text wrap="truncate-end">
                <Text color={saColor}>{saDot} </Text>
                <Text color={theme.text} bold={sa.running}>{sa.label}</Text>
                {desc ? <Text color={theme.muted}>{truncateCells(desc, Math.max(4, innerW - cellWidth(sa.label) - 2))}</Text> : null}
              </Text>
            </Box>
          );
        })
      )}

      {editedFiles.length > 0 ? (
        <>
          <Box height={1} width={innerW} overflow="hidden">
            <Text color={theme.borderSubtle}>{divider}</Text>
          </Box>
          <Box height={1} width={innerW} overflow="hidden">
            <Text color={theme.muted}>FILES</Text>
          </Box>
          {editedFiles.map((f) => {
            const stats = `+${f.linesAdded} -${f.linesRemoved}`;
            const name = truncateCells(f.relPath.split("/").pop() || f.relPath, Math.max(8, innerW - cellWidth(stats) - 2));
            const pad = Math.max(1, innerW - cellWidth(name) - cellWidth(stats));
            return (
              <Box key={f.filePath} height={1} width={innerW} overflow="hidden">
                <Text color={theme.secondary}>{name}</Text>
                <Text>{" ".repeat(pad)}</Text>
                <Text color={theme.diffAdd}>+{f.linesAdded}</Text>
                <Text> </Text>
                <Text color={theme.diffRemove}>-{f.linesRemoved}</Text>
              </Box>
            );
          })}
        </>
      ) : null}

      <Box flexGrow={1} />

      {/* Bottom: Context, Usage & 5h/Weekly Quota Limits */}
      <Box height={1} width={innerW} overflow="hidden">
        <Text color={theme.borderSubtle}>{divider}</Text>
      </Box>
      <Box height={1} width={innerW} justifyContent="space-between" overflow="hidden">
        <Text color={theme.muted}>USAGE & LIMITS</Text>
        <Text color={theme.muted}>{`${glyphs.spark} ${threads.length}t`}</Text>
      </Box>
      {renderBarRow("ctx", ctxPct, ctxPct >= 80 ? theme.warning : theme.accent, ctxDetail)}
      {fiveHrPct !== null ? renderBarRow("5h", fiveHrPct, fiveHrPct <= 15 ? theme.error : theme.accentBright, fiveHrReset ? `↻${fiveHrReset}` : undefined) : null}
      {weeklyPct !== null ? renderBarRow("weekly", weeklyPct, weeklyPct <= 15 ? theme.error : theme.secondary, weeklyReset ? `↻${weeklyReset}` : undefined) : null}
      <Box height={1} width={innerW} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={theme.muted}>↑ </Text>
          <Text color={theme.text}>{sent}</Text>
          <Text color={theme.muted}>  ↓ </Text>
          <Text color={theme.text}>{recv}</Text>
          <Text color={theme.border}>  ·  </Text>
          <Text color={theme.secondary}>{total} tok</Text>
        </Text>
      </Box>
    </Box>
  );
}
