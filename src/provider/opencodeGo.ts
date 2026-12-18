import { randomUUID } from "node:crypto";
import type { ModelOption } from "../cli/components/ModelSelector";

export const OPENCODE_GO_BASE_URL =
  process.env.OPENCODE_GO_BASE_URL || "https://opencode.ai/inference/go/openai/v1";
export const OPENCODE_GO_USAGE_URL = "https://opencode.ai/inference/go/v1/usage";

const OPENCODE_GO_PREFIX = "opencode-go/";

export interface OpenCodeGoRawModel {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  limit?: { context?: number; output?: number };
  modalities?: { input?: string[]; output?: string[] };
  capabilities?: {
    reasoning?: {
      supported?: boolean;
      effort?: string[];
      default?: { type?: string; value?: string };
    };
  };
  cost?: {
    text?: {
      input?: { price?: number };
      output?: { price?: number };
    };
  };
  go?: {
    monthly_usage?: { go?: number; "go-plus"?: number; "go-teams"?: number } | null;
  };
}

export interface OpenCodeGoUsageMeter {
  status?: string;
  percent?: number;
  resetsAt?: string;
}

export interface OpenCodeGoUsage {
  rolling?: OpenCodeGoUsageMeter;
  weekly?: OpenCodeGoUsageMeter;
  monthly?: OpenCodeGoUsageMeter;
}

export function isOpenCodeGoModel(model: string | undefined): boolean {
  return typeof model === "string" && model.toLowerCase().startsWith(OPENCODE_GO_PREFIX);
}

export function stripOpenCodeGoPrefix(model: string): string {
  return isOpenCodeGoModel(model) ? model.slice(OPENCODE_GO_PREFIX.length) : model;
}

export function getOpenCodeApiKey(): string | undefined {
  const key = process.env.OPENCODE_API_KEY?.trim();
  return key || undefined;
}

export function buildOpenCodeHeaders(sessionId: string): Record<string, string> {
  return {
    "x-opencode-session": sessionId,
    "x-opencode-session-id": sessionId,
    "x-session-affinity": sessionId,
    "X-Session-Id": sessionId,
    "x-opencode-client": "morpheus",
    "x-opencode-request": randomUUID(),
    "User-Agent": "morpheus",
  };
}

let cachedCatalog: { fetchedAt: number; raw: OpenCodeGoRawModel[] } | undefined;
const CATALOG_CACHE_MS = 5 * 60_000;

async function fetchRawOpenCodeGoCatalog(signal?: AbortSignal): Promise<OpenCodeGoRawModel[]> {
  if (cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CATALOG_CACHE_MS) {
    return cachedCatalog.raw;
  }

  const apiKey = getOpenCodeApiKey();
  const baseUrl = OPENCODE_GO_BASE_URL.replace(/\/+$/, "");
  const timeout = AbortSignal.timeout(8_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const response = await fetch(`${baseUrl}/models`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": "morpheus",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    signal: combinedSignal,
  });

  if (!response.ok) return cachedCatalog?.raw ?? [];
  const payload = (await response.json()) as { data?: OpenCodeGoRawModel[] };
  const raw = Array.isArray(payload?.data)
    ? payload.data.filter((m) => m && typeof m.id === "string" && (!m.type || m.type === "chat"))
    : [];

  if (raw.length > 0) {
    cachedCatalog = { fetchedAt: Date.now(), raw };
  }
  return raw;
}

function formatContextBadge(contextNum: number | undefined): string {
  if (!contextNum) return "go";
  if (contextNum >= 1_000_000) {
    const millions = contextNum / 1_000_000;
    return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1)}m`;
  }
  return `${Math.round(contextNum / 1000)}k`;
}

export function mapOpenCodeGoModel(m: OpenCodeGoRawModel): ModelOption {
  const contextNum = typeof m.limit?.context === "number" ? m.limit.context : undefined;
  const outputNum = typeof m.limit?.output === "number" ? m.limit.output : undefined;
  const contextLimit = contextNum ? `${contextNum.toLocaleString("en-US")} tokens` : "provider catalog";
  const ctxBadge = formatContextBadge(contextNum);

  const inPrice = m.cost?.text?.input?.price;
  const outPrice = m.cost?.text?.output?.price;
  const isFree = inPrice === 0 && outPrice === 0;
  const costTier = isFree
    ? "$0.00 / free (OpenCode Go)"
    : typeof inPrice === "number" && typeof outPrice === "number"
      ? `OpenCode Go ($${inPrice} in · $${outPrice} out / 1M)`
      : "OpenCode Go subscription";

  const goMonthly = m.go?.monthly_usage?.go;
  const rateLimit = typeof goMonthly === "number"
    ? `5h 20% · wk 50% · mo 100% shared Go pool (~$${goMonthly}/mo equiv)`
    : isFree
      ? "free tier · OpenCode Go"
      : "5h 20% · wk 50% · mo 100% shared Go pool";

  const efforts = Array.isArray(m.capabilities?.reasoning?.effort)
    ? m.capabilities.reasoning.effort
    : undefined;
  const defaultEffort = typeof m.capabilities?.reasoning?.default?.value === "string"
    ? m.capabilities.reasoning.default.value
    : efforts?.includes("medium")
      ? "medium"
      : efforts?.[0];

  const idLower = m.id.toLowerCase();
  const speed = idLower.includes("flash")
    ? "fast"
    : idLower.includes("pro") || idLower.includes("max") || idLower.includes("savant")
      ? "deep reasoning"
      : "balanced";

  return {
    id: `${OPENCODE_GO_PREFIX}${m.id}`,
    name: `${OPENCODE_GO_PREFIX}${m.id}`,
    description: m.description || m.name || m.id,
    category: "opencode",
    providerName: "OpenCode Go (Direct)",
    contextLimit,
    costTier,
    rateLimit,
    badge: isFree ? `${ctxBadge} · free` : `go · ${ctxBadge}`,
    speed,
    ...(outputNum ? { max_tokens: outputNum } : {}),
    ...(Array.isArray(m.modalities?.input) ? { input_modalities: m.modalities.input } : {}),
    ...(Array.isArray(m.modalities?.output) ? { output_modalities: m.modalities.output } : {}),
    ...(efforts && efforts.length > 0
      ? {
          supported_reasoning_efforts: efforts,
          ...(defaultEffort ? { default_reasoning_effort: defaultEffort } : {}),
        }
      : {}),
  };
}

export async function fetchOpenCodeGoModels(signal?: AbortSignal): Promise<ModelOption[]> {
  try {
    const raw = await fetchRawOpenCodeGoCatalog(signal);
    return raw.map(mapOpenCodeGoModel);
  } catch {
    return [];
  }
}

export async function resolveOpenCodeGoContext(
  model: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  try {
    const targetId = stripOpenCodeGoPrefix(model);
    const raw = await fetchRawOpenCodeGoCatalog(signal);
    const match = raw.find((m) => m.id === targetId);
    const ctx = match?.limit?.context;
    return typeof ctx === "number" && Number.isSafeInteger(ctx) && ctx >= 1024 ? ctx : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchOpenCodeGoUsage(signal?: AbortSignal): Promise<OpenCodeGoUsage | undefined> {
  const apiKey = getOpenCodeApiKey();
  if (!apiKey) return undefined;
  try {
    const timeout = AbortSignal.timeout(1_500);
    const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await fetch(OPENCODE_GO_USAGE_URL, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        "User-Agent": "morpheus",
      },
      signal: combinedSignal,
    });
    if (!response.ok) return undefined;
    const payload = (await response.json()) as { usage?: OpenCodeGoUsage };
    return payload?.usage;
  } catch {
    return undefined;
  }
}
