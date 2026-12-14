import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import type { TokenUsage } from "../../core/types";
import { cellWidth, truncateCells } from "../../display/cells";
import { providerOf } from "../providers";
import { theme } from "../theme";
import { formatTokens } from "./ui/kit";
import { AVAILABLE_MODELS } from "./ModelSelector";
import { fetchOpenCodeGoUsage, getOpenCodeApiKey, isOpenCodeGoModel } from "../../provider/opencodeGo";

export function contextUsageText(model: string, usage?: TokenUsage): string {
  const spec = AVAILABLE_MODELS.find(entry => entry.id === model || entry.id === `local/${model}`);
  const capacity = spec?.contextLimit.match(/^([\d,]+)\s+tokens/);
  const catalogLimit = capacity ? Number(capacity[1].replace(/,/g, "")) : undefined;
  const limit = catalogLimit ?? usage?.contextLimit;
  const context = usage?.peakContextTokens ?? 0;
  const used = context === 0 ? "0k" : formatTokens(context);
  return `${used}/${limit ? formatTokens(limit) : "—"}${limit ? ` (${Math.round(context / limit * 100)}%)` : ""}`;
}

export function remainingPercent(value: unknown): string | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const raw = String(value).trim().replace(/%$/, "");
  if (!raw) return null;
  const used = Number(raw);
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  return `${Math.round((100 - used) * 10) / 10}%`;
}

function remainingValue(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const raw = String(value).trim().replace(/%$/, "");
  if (!raw) return null;
  const used = Number(raw);
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  return 100 - used;
}

function formatRemaining(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

function compactResetTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();
  return `↻${time}`;
}

export interface QuotaWindowValue {
  label: string;
  value: string;
  width: number;
}

export function quotaWindowValues(
  details: Record<string, unknown> | undefined,
  showResets: boolean
): QuotaWindowValue[] {
  if (!details) return [];
  const windows = [
    { label: "5h", used: details.fiveHourUsedPercent, reset: details.fiveHourResetsAt },
    { label: "weekly", used: details.weeklyUsedPercent, reset: details.weeklyResetsAt },
    { label: "monthly", used: details.monthlyUsedPercent, reset: details.monthlyResetsAt },
  ];
  return windows.flatMap(({ label, used, reset }) => {
    const remaining = remainingValue(used);
    if (remaining === null) return [];
    const percent = `${formatRemaining(remaining)} left`;
    const resetText = compactResetTime(reset);
    const value = showResets && resetText ? resetText : percent;
    return [{ label, value, width: Math.max(9, percent.length, resetText?.length ?? 0) }];
  });
}

export function quotaSummary(provider: string, details?: Record<string, unknown>): string {
  if (provider === "local") return "quota: local";
  const fiveHourValue = remainingValue(details?.fiveHourUsedPercent);
  const weeklyValue = remainingValue(details?.weeklyUsedPercent);
  const monthlyValue = remainingValue(details?.monthlyUsedPercent);
  const fiveHour = fiveHourValue === null ? null : formatRemaining(fiveHourValue);
  const weekly = weeklyValue === null ? null : formatRemaining(weeklyValue);
  const monthly = monthlyValue === null ? null : formatRemaining(monthlyValue);
  const parts: string[] = [];
  if (fiveHour !== null) parts.push(`5h ${fiveHour} left`);
  if (weekly !== null) parts.push(`weekly ${weekly} left`);
  if (monthly !== null) parts.push(`monthly ${monthly} left`);
  if (provider === "openrouter" && details) {
    const used = details.usage;
    const limit = details.limit;
    if (typeof used === "number" && typeof limit === "number" && Number.isFinite(used) && Number.isFinite(limit)) {
      parts.push(`credit $${Math.max(0, limit - used).toFixed(2)} left`);
    }
  }
  if (!parts.length) {
    if (provider === "claude") return "quota: waiting for Claude usage data";
    if (provider === "antigravity") return "quota: not exposed by Neo";
    return "quota: unavailable";
  }
  return parts.join(" · ");
}

export function UsageFooter({
  usage,
  model,
  baseURL,
  isLocal,
  width,
  height,
  minimal = false,
  hintsOnly = false,
  status = "idle",
  stepCount = 0,
  maxSteps = 25,
  elapsedSeconds = 0,
  editCount = 0,
}: {
  usage?: TokenUsage;
  model: string;
  baseURL?: string;
  isLocal: boolean;
  width: number;
  height: number;
  minimal?: boolean;
  hintsOnly?: boolean;
  status?: "idle" | "running" | "aborted" | "error";
  stepCount?: number;
  maxSteps?: number;
  elapsedSeconds?: number;
  editCount?: number;
}) {
  const category = isLocal ? "local" : providerOf(model, AVAILABLE_MODELS as Array<{ id: string; category: any }>);
  const provider = category === "cloud" ? "openrouter" : category;
  const [quota, setQuota] = useState<{ key: string; text: string; details?: Record<string, unknown> } | null>(null);
  const key = `${baseURL}:${provider}`;
  useEffect(() => {
    if (provider === "local") return;
    let disposed = false;
    let request: AbortController | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let initialQuotaRetries = 0;
    const refresh = async () => {
      if (retryTimer) clearTimeout(retryTimer);
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 4000);
      let text = "quota: status service unavailable";
      let details: Record<string, unknown> | undefined;
      try {
        if (isOpenCodeGoModel(model) || (provider === "opencode" && getOpenCodeApiKey())) {
          const goUsage = await fetchOpenCodeGoUsage(request.signal);
          if (goUsage) {
            details = {
              fiveHourUsedPercent: goUsage.rolling?.percent,
              fiveHourResetsAt: goUsage.rolling?.resetsAt,
              weeklyUsedPercent: goUsage.weekly?.percent,
              weeklyResetsAt: goUsage.weekly?.resetsAt,
              monthlyUsedPercent: goUsage.monthly?.percent,
              monthlyResetsAt: goUsage.monthly?.resetsAt,
            };
            text = quotaSummary(provider, details);
          } else {
            text = getOpenCodeApiKey() ? "quota: unavailable" : "quota: OPENCODE_API_KEY required";
          }
        } else {
          const endpoint = `${(baseURL ?? "http://127.0.0.1:8787/v1").replace(/\/$/, "").replace(/\/v1$/, "")}/v1/auth/status`;
          const response = await fetch(endpoint, { signal: request.signal });
          if (response.ok) {
            const data = await response.json() as { providers?: Array<{ provider: string; authenticated: boolean; details?: Record<string, unknown> }> };
            const entry = data.providers?.find((entry) => entry.provider === provider);
            details = entry?.details;
            text = entry?.authenticated
              ? quotaSummary(provider, entry.details)
              : entry ? "quota: provider sign in required" : "quota: provider not configured";
          }
        }
      } catch {} finally {
        clearTimeout(timeout);
      }
      if (!disposed) {
        setQuota({ key, text, details });
        const quotaNotReady = (provider === "antigravity" && text === "quota: not exposed by Neo") ||
          (provider === "claude" && text === "quota: waiting for Claude usage data");
        if (quotaNotReady && initialQuotaRetries < 6) {
          initialQuotaRetries++;
          retryTimer = setTimeout(() => void refresh(), 10_000);
        }
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    return () => { disposed = true; clearInterval(timer); if (retryTimer) clearTimeout(retryTimer); request?.abort(); };
  }, [baseURL, provider, key]);

  const spec = AVAILABLE_MODELS.find(entry => entry.id === model || entry.id === `local/${model}`);
  const capacity = spec?.contextLimit.match(/^([\d,]+)\s+tokens/);
  const catalogLimit = capacity ? Number(capacity[1].replace(/,/g, "")) : undefined;
  const limit = catalogLimit ?? usage?.contextLimit;
  const contextTokens = usage?.peakContextTokens ?? 0;
  const pct = limit ? `${Math.round((contextTokens / limit) * 100)}% ctx` : contextTokens > 0 ? `${formatTokens(contextTokens)} ctx` : "0% ctx";

  const mins = Math.floor(elapsedSeconds / 60);
  const secs = String(elapsedSeconds % 60).padStart(2, "0");
  const isRunning = status === "running";
  const isError = status === "error";
  const isAborted = status === "aborted";
  const dot = isRunning ? "●" : "○";
  const dotColor = isRunning ? theme.accentBright : isError ? theme.error : isAborted ? theme.warning : theme.muted;
  const stateLabel = isRunning
    ? `working ${stepCount}/${maxSteps} · ${mins}:${secs}`
    : isError
    ? "error"
    : isAborted
    ? "stopped"
    : "idle";

  const editsLabel = editCount > 0 ? ` · ${editCount} ${editCount === 1 ? "edit" : "edits"}` : "";
  const leftSummary = `${dot} ${stateLabel} · ${pct}${editsLabel}`;

  const segments = quota?.key === key ? quotaWindowValues(quota.details, false) : [];
  if (!minimal) {
    const hasRecordedTokens = Boolean(usage && (usage.promptTokens > 0 || usage.completionTokens > 0));
    const canShowTotals = Boolean(usage && (usage.reported !== false || hasRecordedTokens));
    const estimatePrefix = usage?.reported === false && hasRecordedTokens ? "~" : "";
    const sent = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.promptTokens)}` : "—";
    const received = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.completionTokens)}` : "—";
    const contextText = contextUsageText(model, usage);
    const quotaText = provider === "local" ? "quota: local" : quota?.key === key
      ? quota.text
      : "quota: checking…";
    return <UsageFooterContent sent={sent} received={received} context={contextText} quota={quotaText} quotaSegments={segments} quotaOpacity={1} width={width} height={height} />;
  }

  if (hintsOnly) {
    return (
      <Box width={width} height={height} paddingX={1} flexDirection="row" justifyContent="space-between" alignItems="center" backgroundColor={theme.bg} overflow="hidden">
        <Text color={theme.muted} wrap="truncate-end">
          / commands  ·  tab thoughts  ·  → inspect
        </Text>
        <Text color={theme.muted}>{model}</Text>
      </Box>
    );
  }

  const compactQuota = segments.length > 0
    ? segments.map((s) => `${s.label} ${s.value}`).join(" · ")
    : "";
  const hasRecordedTokens = Boolean(usage && (usage.promptTokens > 0 || usage.completionTokens > 0));
  const canShowTotals = Boolean(usage && (usage.reported !== false || hasRecordedTokens));
  const estimatePrefix = usage?.reported === false && hasRecordedTokens ? "~" : "";
  const sent = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.promptTokens)}` : "—";
  const received = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.completionTokens)}` : "—";
  const tokenSummary = `↑ ${sent} · ↓ ${received}`;
  const validQuotaText =
    quota?.key === key &&
    quota.text &&
    !quota.text.includes("unavailable") &&
    !quota.text.includes("checking") &&
    !quota.text.includes("not exposed") &&
    !quota.text.includes("waiting")
      ? quota.text
      : "";
  const rightText =
    compactQuota ||
    (provider === "local" ? "quota: local" : validQuotaText || tokenSummary);
  const innerWidth = Math.max(0, width - 2);
  const rightBudget = Math.max(0, innerWidth - cellWidth(leftSummary) - 3);

  return (
    <Box width={width} height={height} paddingX={1} flexDirection="row" justifyContent="space-between" alignItems="center" backgroundColor={theme.bg} overflow="hidden">
      <Box flexShrink={0}>
        <Text wrap="truncate-end">
          <Text color={dotColor}>{dot} </Text>
          <Text color={isRunning ? theme.text : theme.muted}>{stateLabel}</Text>
          <Text color={theme.borderSubtle}> · </Text>
          <Text color={theme.muted}>{pct}</Text>
          {editCount > 0 ? (
            <>
              <Text color={theme.borderSubtle}> · </Text>
              <Text color={theme.secondary}>{editCount} {editCount === 1 ? "edit" : "edits"}</Text>
            </>
          ) : null}
        </Text>
      </Box>
      {rightText && rightBudget > 8 ? (
        <Box flexShrink={1} overflow="hidden">
          <Text color={theme.muted} wrap="truncate-start">
            {truncateCells(rightText, rightBudget)}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

function blendColor(from: string, to: string, opacity: number): string {
  const [fr, fg, fb] = theme.hexToRgb(from);
  const [tr, tg, tb] = theme.hexToRgb(to);
  const mix = (a: number, b: number) => Math.round(a + (b - a) * (1 - opacity));
  return `#${[mix(fr, tr), mix(fg, tg), mix(fb, tb)].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

export function UsageFooterContent({ sent, received, context, quota, quotaSegments, quotaOpacity = 1, width, height }: {
  sent: string; received: string; context: string; quota: string; quotaSegments?: QuotaWindowValue[]; quotaOpacity?: number; width: number; height: number;
}) {
  const innerWidth = Math.max(0, width - 4);
  const contextLabel = width < 70 ? "peak ctx" : "peak context";
  const leftText = `↑ ${sent}  ↓ ${received}    ${contextLabel} ${context}`;
  const leftWidth = cellWidth(leftText);
  const quotaSegmentsWidth = quotaSegments?.reduce((total, segment) => total + cellWidth(segment.label) + 1 + segment.width, Math.max(0, quotaSegments.length - 1) * 3) ?? 0;
  const quotaNaturalWidth = Math.min(quotaSegments?.length ? quotaSegmentsWidth : cellWidth(quota), innerWidth);
  const quotaWidth = Math.min(quotaNaturalWidth, height === 1 ? Math.max(0, innerWidth - leftWidth - 4) : innerWidth);
  const quotaParts = truncateCells(quota, quotaWidth).split(" · ");
  const quotaNode = quotaSegments?.length ? (
    <Text wrap="truncate-end">
      {quotaSegments.map((segment, index) => (
        <Text key={segment.label}>
          {index > 0 ? <Text color={theme.border}>{"   "}</Text> : null}
          <Text color={theme.muted}>{segment.label} </Text>
          <Text color={blendColor(theme.secondary, theme.bg, quotaOpacity)}>
            {segment.value.padEnd(segment.width)}
          </Text>
        </Text>
      ))}
    </Text>
  ) : (
    <Text wrap="truncate-end">
      {quotaParts.map((part, index) => {
        const split = part.indexOf(" ");
        return <Text key={index}>
          {index > 0 ? <Text color={theme.border}>{"   "}</Text> : null}
          <Text color={theme.muted}>{split < 0 ? part : part.slice(0, split)}</Text>
          {split >= 0 ? <Text color={theme.secondary}>{part.slice(split)}</Text> : null}
        </Text>;
      })}
    </Text>
  );
  const leftNode = (
    <Text wrap="truncate-end">
      <Text color={theme.muted}>↑ </Text><Text color={sent === "—" ? theme.muted : theme.text}>{sent}</Text>
      <Text color={theme.muted}>  ↓ </Text><Text color={received === "—" ? theme.muted : theme.text}>{received}</Text>
      <Text color={theme.muted}>{`    ${contextLabel} `}</Text><Text color={context === "—" ? theme.muted : theme.secondary}>{context}</Text>
    </Text>
  );
  return (
    <Box width={width} height={height} paddingX={2} flexDirection="column" backgroundColor={theme.bg} overflow="hidden">
      <Box height={1} width={innerWidth} justifyContent="space-between" alignItems="center" overflow="hidden">
        <Box flexShrink={0}>{leftNode}</Box>
        {height === 1 && quotaWidth > 0 ? <Box width={quotaWidth} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box> : null}
      </Box>
      {height > 1 && quotaWidth > 0 ? (
        <Box width={innerWidth} height={1} justifyContent="flex-end" overflow="hidden">
          <Box width={quotaWidth} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box>
        </Box>
      ) : null}
    </Box>
  );
}
