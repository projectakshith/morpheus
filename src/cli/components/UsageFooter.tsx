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

function resetTime(value: unknown, weekly = false): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return weekly
    ? date.toLocaleDateString([], { month: "short", day: "numeric" })
    : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s/g, "").toLowerCase();
}

export function quotaSummary(provider: string, details?: Record<string, unknown>): string {
  if (provider === "local") return "quota: local";
  const fiveHour = remainingPercent(details?.fiveHourUsedPercent);
  const weekly = remainingPercent(details?.weeklyUsedPercent);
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

export function quotaResetSummary(provider: string, details?: Record<string, unknown>): string | null {
  const parts: string[] = [];
  if (remainingPercent(details?.fiveHourUsedPercent) !== null) {
    const reset = resetTime(details?.fiveHourResetsAt);
    if (reset) parts.push(`5h ↻${reset}`);
  }
  if (remainingPercent(details?.weeklyUsedPercent) !== null) {
    const reset = resetTime(details?.weeklyResetsAt, true);
    if (reset) parts.push(`wk ↻${reset}`);
  }
  if (provider === "openrouter" && !parts.length) return null;
  return parts.length ? parts.join(" · ") : null;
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
      const time = (Date.now() - startedAt) % 9000;
      if (time < 6000) setQuotaAnimation({ showResets: false, opacity: 1 });
      else if (time < 6250) setQuotaAnimation({ showResets: false, opacity: 1 - (time - 6000) / 250 });
      else if (time < 6500) setQuotaAnimation({ showResets: true, opacity: (time - 6250) / 250 });
      else if (time < 8500) setQuotaAnimation({ showResets: true, opacity: 1 });
      else if (time < 8750) setQuotaAnimation({ showResets: true, opacity: 1 - (time - 8500) / 250 });
      else setQuotaAnimation({ showResets: false, opacity: Math.min(1, (time - 8750) / 250) });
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
    ? quotaAnimation.showResets
      ? quotaResetSummary(provider, quota.details) ?? quota.text
      : quota.text
    : "quota: checking…";
  const resetText = quota?.key === key ? quotaResetSummary(provider, quota.details) : null;
  const quotaWidth = Math.max(cellWidth(quota?.text ?? "quota: checking…"), cellWidth(resetText ?? ""));
  return <UsageFooterContent sent={sent} received={received} context={contextText} quota={quotaText} quotaWidth={quotaWidth} quotaOpacity={quotaAnimation.opacity} width={width} height={height} />;
}

export function UsageFooterContent({ sent, received, context, quota, quotaWidth, quotaOpacity, width, height }: {
  sent: string; received: string; context: string; quota: string; quotaWidth?: number; quotaOpacity?: number; width: number; height: number;
}) {
  const innerWidth = Math.max(0, width - 4);
  const contextLabel = width < 70 ? "peak ctx" : "peak context";
  const leftText = `↑ ${sent}  ↓ ${received}    ${contextLabel} ${context}`;
  const rightWidth = Math.min(quotaWidth ?? cellWidth(quota), height === 1 ? Math.max(0, innerWidth - cellWidth(leftText) - 4) : innerWidth);
  const quotaParts = truncateCells(quota, rightWidth).split(" · ");
  const opacity = Math.max(0, Math.min(1, quotaOpacity ?? 1));
  const fade = (from: string, to: string) => {
    const [fr, fg, fb] = theme.hexToRgb(from);
    const [tr, tg, tb] = theme.hexToRgb(to);
    const channel = (a: number, b: number) => Math.round(a + (b - a) * (1 - opacity));
    return `#${[channel(fr, tr), channel(fg, tg), channel(fb, tb)].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  };
  const quotaNode = (
    <Text wrap="truncate-end">
      {quotaParts.map((part, index) => {
        const split = part.indexOf(" ");
        return <Text key={index}>
          {index > 0 ? <Text color={theme.border}>{"   "}</Text> : null}
          <Text color={fade(theme.muted, theme.bg)}>{split < 0 ? part : part.slice(0, split)}</Text>
          {split >= 0 ? <Text color={fade(theme.secondary, theme.bg)}>{part.slice(split)}</Text> : null}
        </Text>;
      })}
    </Text>
  );
  return (
    <Box width={width} height={height} paddingX={2} flexDirection="column" backgroundColor={theme.bg} overflow="hidden">
      <Box height={1} width={innerWidth} justifyContent="space-between" overflow="hidden">
        <Box flexShrink={0}>
          <Text wrap="truncate-end">
            <Text color={theme.muted}>↑ </Text><Text color={sent === "—" ? theme.muted : theme.text}>{sent}</Text>
            <Text color={theme.muted}>  ↓ </Text><Text color={received === "—" ? theme.muted : theme.text}>{received}</Text>
            <Text color={theme.muted}>{`    ${contextLabel} `}</Text><Text color={context === "—" ? theme.muted : theme.secondary}>{context}</Text>
          </Text>
        </Box>
        {height === 1 ? <Box width={rightWidth} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box> : null}
      </Box>
      {height > 1 ? <Box width={innerWidth} height={1} justifyContent="flex-end" overflow="hidden">{quotaNode}</Box> : null}
    </Box>
  );
}
