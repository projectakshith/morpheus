import React, { useEffect, useState } from "react";
import { Box, Text } from "ink";
import type { TokenUsage } from "../../core/types";
import { cellWidth, truncateCells } from "../../display/cells";
import { providerOf } from "../providers";
import { theme } from "../theme";
import { formatTokens } from "./ui/kit";
import { AVAILABLE_MODELS } from "./ModelSelector";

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

function compactResetTime(value: unknown, weekly: boolean): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const reset = date.toLocaleString([], weekly
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { hour: "numeric", minute: "2-digit" });
  return `↻ ${reset.replace(/,/g, "").replace(/\s+/g, " ").trim()}`;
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
    { label: "5h", used: details.fiveHourUsedPercent, reset: details.fiveHourResetsAt, weekly: false },
    { label: "weekly", used: details.weeklyUsedPercent, reset: details.weeklyResetsAt, weekly: true },
  ];
  return windows.flatMap(({ label, used, reset, weekly }) => {
    const remaining = remainingValue(used);
    if (remaining === null) return [];
    const percent = `${formatRemaining(remaining)} left`;
    const resetText = compactResetTime(reset, weekly);
    const value = showResets && resetText ? resetText : percent;
    return [{ label, value, width: Math.max(percent.length, resetText?.length ?? 0) }];
  });
}

export function quotaSummary(provider: string, details?: Record<string, unknown>): string {
  if (provider === "local") return "quota: local";
  const fiveHourValue = remainingValue(details?.fiveHourUsedPercent);
  const weeklyValue = remainingValue(details?.weeklyUsedPercent);
  const fiveHour = fiveHourValue === null ? null : formatRemaining(fiveHourValue);
  const weekly = weeklyValue === null ? null : formatRemaining(weeklyValue);
  const parts: string[] = [];
  if (fiveHour !== null) parts.push(`5h ${fiveHour} left`);
  if (weekly !== null) parts.push(`weekly ${weekly} left`);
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

export function UsageFooter({ usage, model, baseURL, isLocal, width, height }: {
  usage?: TokenUsage;
  model: string;
  baseURL?: string;
  isLocal: boolean;
  width: number;
  height: number;
}) {
  const category = isLocal ? "local" : providerOf(model, AVAILABLE_MODELS);
  const provider = category === "cloud" ? "openrouter" : category;
  const [quota, setQuota] = useState<{ key: string; text: string; details?: Record<string, unknown> } | null>(null);
  const [quotaAnimation, setQuotaAnimation] = useState({ showResets: false, opacity: 1 });
  const key = `${baseURL}:${provider}`;
  useEffect(() => {
    if (provider === "local") return;
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const time = (Date.now() - startedAt) % 12800;
      const ease = (progress: number) => progress * progress * (3 - 2 * progress);
      let showResets = false;
      let opacity = 1;
      if (time < 6000) {
        opacity = 1;
      } else if (time < 6700) {
        opacity = 1 - ease((time - 6000) / 700);
      } else if (time < 7400) {
        showResets = true;
        opacity = ease((time - 6700) / 700);
      } else if (time < 11400) {
        showResets = true;
        opacity = 1;
      } else if (time < 12100) {
        showResets = true;
        opacity = 1 - ease((time - 11400) / 700);
      } else {
        opacity = ease((time - 12100) / 700);
      }
      setQuotaAnimation((current) => current.showResets === showResets && Math.abs(current.opacity - opacity) < 0.01
        ? current
        : { showResets, opacity });
    }, 40);
    return () => clearInterval(timer);
  }, [provider, key]);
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

  const hasRecordedTokens = Boolean(usage && (usage.promptTokens > 0 || usage.completionTokens > 0));
  const canShowTotals = Boolean(usage && (usage.reported !== false || hasRecordedTokens));
  const estimatePrefix = usage?.reported === false && hasRecordedTokens ? "~" : "";
  const sent = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.promptTokens)}` : "—";
  const received = canShowTotals ? `${estimatePrefix}${formatTokens(usage!.completionTokens)}` : "—";
  const contextText = contextUsageText(model, usage);
  const quotaText = provider === "local" ? "quota: local" : quota?.key === key
    ? quota.text
    : "quota: checking…";
  const segments = quota?.key === key ? quotaWindowValues(quota.details, quotaAnimation.showResets) : [];
  return <UsageFooterContent sent={sent} received={received} context={contextText} quota={quotaText} quotaSegments={segments} quotaOpacity={quotaAnimation.opacity} width={width} height={height} />;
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
  const tokenText = `↑ ${sent}  ↓ ${received}`;
  const contextText = `${contextLabel} ${context}`;
  const tokenWidth = cellWidth(tokenText);
  const contextWidth = cellWidth(contextText);
  const quotaSegmentsWidth = quotaSegments?.reduce((total, segment) => total + cellWidth(segment.label) + 1 + segment.width, Math.max(0, quotaSegments.length - 1) * 3) ?? 0;
  const quotaNaturalWidth = Math.min(quotaSegments?.length ? quotaSegmentsWidth : cellWidth(quota), innerWidth);
  const quotaWidth = Math.min(quotaNaturalWidth, Math.max(0, innerWidth - tokenWidth - contextWidth - 6));
  const quotaParts = truncateCells(quota, quotaWidth).split(" · ");
  const quotaNode = quotaSegments?.length ? (
    <Text wrap="truncate-end">
      {quotaSegments.map((segment, index) => (
        <Text key={segment.label}>
          {index > 0 ? <Text color={theme.border}>{"   "}</Text> : null}
          <Text color={theme.muted}>{segment.label} </Text>
          <Text color={blendColor(theme.secondary, theme.bg, quotaOpacity)}>
            {index < quotaSegments.length - 1 ? segment.value.padEnd(segment.width) : segment.value}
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
  const tokenNode = (
    <Text wrap="truncate-end">
      <Text color={theme.muted}>↑ </Text><Text color={sent === "—" ? theme.muted : theme.text}>{sent}</Text>
      <Text color={theme.muted}>  ↓ </Text><Text color={received === "—" ? theme.muted : theme.text}>{received}</Text>
    </Text>
  );
  const contextNode = (
    <Text wrap="truncate-end">
      <Text color={theme.muted}>{`${contextLabel} `}</Text><Text color={context === "—" ? theme.muted : theme.secondary}>{context}</Text>
    </Text>
  );
  const rightNode = (
    <Box flexDirection="row" flexShrink={0} overflow="hidden">
      <Box flexShrink={0}>{contextNode}</Box>
      {quotaWidth > 0 ? <Text color={theme.border}>   </Text> : null}
      {quotaWidth > 0 ? <Box width={quotaWidth} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box> : null}
    </Box>
  );
  return (
    <Box width={width} height={height} paddingX={2} flexDirection="column" backgroundColor={theme.bg} overflow="hidden">
      <Box height={1} width={innerWidth} justifyContent="space-between" alignItems="center" overflow="hidden">
        <Box flexShrink={0}>{tokenNode}</Box>
        {height === 1 ? rightNode : <Box flexShrink={0}>{contextNode}</Box>}
      </Box>
      {height > 1 && quotaWidth > 0 ? (
        <Box width={innerWidth} height={1} justifyContent="flex-end" overflow="hidden">
          <Box width={quotaWidth} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box>
        </Box>
      ) : null}
    </Box>
  );
}
