import React, { useState, useEffect, useMemo, useRef } from "react";
import { Box, Text, useInput } from "ink";
import { theme } from "../theme";
import { truncateCells } from "../../display/cells";
import {
  Modal,
  Split,
  Tabs,
  RowList,
  Lines,
  ListRow,
  KeyValue,
  StatusValue,
  Callout,
  Blank,
  wrapWords,
  formatTokens,
} from "./ui/kit";
import { loadFavoriteModels, saveFavoriteModels, favoriteModels } from "../../core/modelFavorites";
import { loadPreferredReasoningEffort, savePreferredReasoningEffort } from "../../core/userSettings";
import type { TokenUsage } from "../../core/types";
import { modelApiHeaders } from "../../provider/modelApiAuth";
import { fetchOpenCodeGoModels } from "../../provider/opencodeGo";
import type { ProviderKey } from "../providers";

export interface ModelOption {
  id: string;
  name: string;
  description: string;
  category: ProviderKey;
  providerName: string;
  contextLimit: string;
  costTier: string;
  rateLimit: string;
  badge: string;
  speed: string;
  max_tokens?: number;
  input_modalities?: string[];
  output_modalities?: string[];
  endpoint_capabilities?: string[];
  supported_parameters?: string[];
  default_reasoning_effort?: string;
  supported_reasoning_efforts?: string[];
}

export const AVAILABLE_MODELS: ModelOption[] = [
  {
    id: "opencode/deepseek-v4.1-flash",
    name: "opencode/deepseek-v4.1-flash",
    description: "DeepSeek V4.1 Flash through OpenCode Console pay-as-you-go",
    category: "opencode",
    providerName: "OpenCode Console",
    contextLimit: "provider catalog",
    costTier: "API key and workspace balance required",
    rateLimit: "account limits apply",
    badge: "console · deepseek flash",
    speed: "fast",
  },
  {
    id: "opencode-go/deepseek-v4.1-flash",
    name: "opencode-go/deepseek-v4.1-flash",
    description: "DeepSeek V4.1 Flash through the OpenCode Go subscription API",
    category: "opencode",
    providerName: "OpenCode Go",
    contextLimit: "provider catalog",
    costTier: "Go subscription and Console API key required",
    rateLimit: "account limits apply",
    badge: "go · deepseek flash",
    speed: "fast",
  },
  /* Claude (Anthropic Pro Direct Inference) */
  {
    id: "claude/claude-opus-5-5",
    name: "claude/claude-opus-5-5",
    description: "opus 5.5 (flagship reasoning & coding)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "1,000,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · opus",
    speed: "fast",
  },
  {
    id: "claude/claude-sonnet-5",
    name: "claude/claude-sonnet-5",
    description: "sonnet 5 (high speed & intelligence)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "1,000,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · sonnet",
    speed: "ultra-fast",
  },
  {
    id: "claude/claude-fable-5-2",
    name: "claude/claude-fable-5-2",
    description: "fable 5.2 (long-horizon reasoning & agentic work)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "1,000,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · fable",
    speed: "moderate",
  },
  {
    id: "claude/claude-sonnet-5-5",
    name: "claude/claude-sonnet-5-5",
    description: "sonnet 5.5 (speed and intelligence)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "1,000,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · sonnet",
    speed: "ultra-fast",
  },
  {
    id: "claude/claude-haiku-5-5",
    name: "claude/claude-haiku-5-5",
    description: "haiku 5.5 (fast, cost-effective tasks)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "200,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "200k · haiku",
    speed: "lightning",
  },
  {
    id: "claude/claude-haiku-4-5",
    name: "claude/claude-haiku-4-5",
    description: "haiku 4.5 (low latency & concise)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "200,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "200k · haiku",
    speed: "lightning",
  },
  {
    id: "claude/claude-opus-4-5",
    name: "claude/claude-opus-4-5",
    description: "opus 4.5 (deep architecture & refactor)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "1,000,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · opus",
    speed: "moderate",
  },
  {
    id: "claude/claude-sonnet-4-5",
    name: "claude/claude-sonnet-4-5",
    description: "sonnet 4.5 (balanced coding)",
    category: "claude",
    providerName: "claude pro (anthropic)",
    contextLimit: "200,000 tokens",
    costTier: "claude pro / oauth",
    rateLimit: "5h rolling window",
    badge: "200k · sonnet",
    speed: "fast",
  },

  /* Codex (ChatGPT Plus / Pro OAuth) */
  {
    id: "codex/gpt-6.1-sol",
    name: "codex/gpt-6.1-sol",
    description: "gpt 6.1 sol (flagship reasoning)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "128,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "128k · plus",
    speed: "fast",
  },
  {
    id: "codex/gpt-6-astra",
    name: "codex/gpt-6-astra",
    description: "gpt 6 astra (flagship, most capable)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "1,050,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · flagship",
    speed: "moderate",
  },
  {
    id: "codex/gpt-6.1-terra",
    name: "codex/gpt-6.1-terra",
    description: "gpt 6.1 terra (fast visual reasoning & computer use)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "1,050,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "1m · fast",
    speed: "ultra-fast",
  },
  {
    id: "codex/gpt-6-sol",
    name: "codex/gpt-6-sol",
    description: "gpt 6 sol (deep code & agent)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "128,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "128k · plus",
    speed: "fast",
  },
  {
    id: "codex/gpt-6-luna",
    name: "codex/gpt-6-luna",
    description: "gpt 6 luna (lightweight & snappy)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "128,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "128k · fast",
    speed: "ultra-fast",
  },
  {
    id: "codex/gpt-5.6-sol",
    name: "codex/gpt-5.6-sol",
    description: "gpt 5.6 sol (reliable & balanced)",
    category: "codex",
    providerName: "chatgpt plus (codex)",
    contextLimit: "128,000 tokens",
    costTier: "chatgpt plus / oauth",
    rateLimit: "5h rolling window",
    badge: "128k · plus",
    speed: "fast",
  },

  /* Antigravity (Google Cloud Code) */
  {
    id: "flash",
    name: "flash (gemini-3.8-flash)",
    description: "gemini 3.8 flash (fast & smart)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "1,048,576 tokens (1m)",
    costTier: "free / included",
    rateLimit: "60 rpm · 4m tpm",
    badge: "1m · free",
    speed: "ultra-fast",
  },
  {
    id: "gemini-3.8-flash-high",
    name: "gemini-3.8-flash-high",
    description: "gemini 3.8 flash (high effort)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "1,048,576 tokens (1m)",
    costTier: "free / included",
    rateLimit: "60 rpm · 4m tpm",
    badge: "1m · free",
    speed: "ultra-fast",
  },
  {
    id: "claude-opus-4-6-thinking",
    name: "claude-opus-4-6-thinking",
    description: "claude opus 4.6 (deep reasoning)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "200,000 tokens",
    costTier: "free / included",
    rateLimit: "60 rpm · 2m tpm",
    badge: "200k · think",
    speed: "moderate",
  },
  {
    id: "claude-sonnet-4-6",
    name: "claude-sonnet-4-6",
    description: "claude sonnet 4.6 (thinking)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "200,000 tokens",
    costTier: "free / included",
    rateLimit: "60 rpm · 2m tpm",
    badge: "200k · fast",
    speed: "fast",
  },
  {
    id: "gemini-3.1-pro-high",
    name: "gemini-3.1-pro-high",
    description: "gemini 3.1 pro (high effort)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "2,097,152 tokens (2m)",
    costTier: "free / included",
    rateLimit: "60 rpm · 4m tpm",
    badge: "2m · pro",
    speed: "fast",
  },
  {
    id: "gemini-3.6-flash-high",
    name: "gemini-3.6-flash-high",
    description: "gemini 3.6 flash (high)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "1,048,576 tokens (1m)",
    costTier: "free / included",
    rateLimit: "60 rpm · 4m tpm",
    badge: "1m · fast",
    speed: "ultra-fast",
  },
  {
    id: "gpt-oss-120b-medium",
    name: "gpt-oss-120b-medium",
    description: "gpt-oss 120b (medium)",
    category: "antigravity",
    providerName: "antigravity oauth",
    contextLimit: "128,000 tokens",
    costTier: "free / included",
    rateLimit: "60 rpm · 2m tpm",
    badge: "128k · free",
    speed: "fast",
  },

  /* Local Ollama (Zero Cost / On-Device) */
  {
    id: "local/qwen2.5-coder:7b",
    name: "local/qwen2.5-coder:7b",
    description: "qwen 2.5 coder 7b (on-device)",
    category: "local",
    providerName: "local ollama (11434)",
    contextLimit: "32,768 tokens",
    costTier: "zero cost (on-device)",
    rateLimit: "unlimited (hardware)",
    badge: "32k · local",
    speed: "gpu / metal",
  },
  {
    id: "local/qwen3:14b",
    name: "local/qwen3:14b",
    description: "qwen 3 14b (on-device)",
    category: "local",
    providerName: "local ollama (11434)",
    contextLimit: "32,768 tokens",
    costTier: "zero cost (on-device)",
    rateLimit: "unlimited (hardware)",
    badge: "32k · local",
    speed: "gpu / metal",
  },
  {
    id: "local/llama3.3",
    name: "local/llama3.3",
    description: "llama 3.3 (on-device)",
    category: "local",
    providerName: "local ollama (11434)",
    contextLimit: "128,000 tokens",
    costTier: "zero cost (on-device)",
    rateLimit: "unlimited (hardware)",
    badge: "128k · local",
    speed: "gpu / metal",
  },

  /* Groq */
  {
    id: "groq/openai/gpt-oss-120b",
    name: "groq/openai/gpt-oss-120b",
    description: "gpt-oss 120b (groq)",
    category: "cloud",
    providerName: "groq",
    contextLimit: "131,072 tokens",
    costTier: "free tier",
    rateLimit: "groq free tier",
    badge: "131k · groq",
    speed: "very fast",
  },
  {
    id: "groq/openai/gpt-oss-20b",
    name: "groq/openai/gpt-oss-20b",
    description: "gpt-oss 20b (groq)",
    category: "cloud",
    providerName: "groq",
    contextLimit: "131,072 tokens",
    costTier: "free tier",
    rateLimit: "groq free tier",
    badge: "131k · groq",
    speed: "very fast",
  },
  {
    id: "groq/qwen/qwen3.8-27b",
    name: "groq/qwen/qwen3.8-27b",
    description: "qwen 3.8 27b (groq)",
    category: "cloud",
    providerName: "groq",
    contextLimit: "131,072 tokens",
    costTier: "free tier",
    rateLimit: "groq free tier",
    badge: "131k · groq",
    speed: "very fast",
  },

  /* Cloud OpenRouter (100% Free Tier Models & Hosted NVIDIA Nemotron) */
  {
    id: "cloud/nvidia/nemotron-3.5-lightning:free",
    name: "cloud/nvidia/nemotron-3.5-lightning:free",
    description: "nemotron 3.5 lightning (nvidia)",
    category: "cloud",
    providerName: "nvidia / openrouter",
    contextLimit: "128,000 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "free tier",
    badge: "128k · free",
    speed: "fast",
  },
  {
    id: "cloud/nvidia/nemotron-3-ultra-550b-a55b:free",
    name: "cloud/nvidia/nemotron-3-ultra-550b-a55b:free",
    description: "nemotron 3 ultra 550b (nvidia reasoning)",
    category: "cloud",
    providerName: "nvidia / openrouter",
    contextLimit: "128,000 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "free tier",
    badge: "128k · free",
    speed: "deep reasoning",
  },
  {
    id: "cloud/qwen/qwen3.8-27b:free",
    name: "cloud/qwen/qwen3.8-27b:free",
    description: "qwen 3.8 27b",
    category: "cloud",
    providerName: "openrouter cloud",
    contextLimit: "32,768 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "free tier",
    badge: "32k · free",
    speed: "fast",
  },
  {
    id: "cloud/deepseek/deepseek-r1:free",
    name: "cloud/deepseek/deepseek-r1:free",
    description: "deepseek r1 (671b reasoning)",
    category: "cloud",
    providerName: "openrouter cloud",
    contextLimit: "128,000 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "free tier",
    badge: "128k · free",
    speed: "moderate",
  },
  {
    id: "cloud/meta-llama/llama-3.3-70b-instruct:free",
    name: "cloud/meta-llama/llama-3.3-70b-instruct:free",
    description: "llama 3.3 70b instruct",
    category: "cloud",
    providerName: "openrouter cloud",
    contextLimit: "128,000 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "free tier",
    badge: "128k · free",
    speed: "fast",
  },
  {
    id: "cloud/stealth/space-bunny-alpha",
    name: "cloud/stealth/space-bunny-alpha",
    description: "space bunny alpha (1m context)",
    category: "cloud",
    providerName: "openrouter cloud",
    contextLimit: "1,000,000 tokens",
    costTier: "$0.00 / 100% free",
    rateLimit: "tier bound",
    badge: "1m · free",
    speed: "cloud api",
  },
];

export interface ModelSelectorProps {
  currentModel: string;
  currentEffort?: string;
  onSelect: (modelId: string, effort?: string) => void;
  selectionContext?: string;
  onInherit?: () => void;
  onClose: () => void;
  baseURL?: string;
  width?: number;
  height?: number;
  usage?: TokenUsage;
}

export type CategoryKey = string;

const liveModelsCache = new Map<string, ModelOption[]>();

export function cacheLiveModels(baseURL: string, models: ModelOption[]): void {
  const rootBase = baseURL.endsWith("/v1") ? baseURL.slice(0, -3) : baseURL;
  if (models.length > 0) {
    liveModelsCache.set(rootBase, models);
  }
}

export function isFreeModel(model: ModelOption): boolean {
  if (model.category === "local") return false;
  if (model.category === "auto") return true;
  if (/(:free|-free)$/i.test(model.id)) return true;
  return /\bfree\b|\$0\.00/i.test(`${model.costTier ?? ""} ${model.badge ?? ""}`);
}

const FAMILY_RULES: Array<{ family: string; pattern: RegExp }> = [
  { family: "auto", pattern: /(^|\/)auto([/:_-]|$)/i },
  { family: "deepseek", pattern: /deepseek/i },
  { family: "claude", pattern: /claude|anthropic/i },
  { family: "gpt / openai", pattern: /(^|[/._-])(gpt|openai|o[134](-|$)|codex)/i },
  { family: "gemini", pattern: /gemini/i },
  { family: "gemma", pattern: /gemma/i },
  { family: "qwen", pattern: /qwen/i },
  { family: "glm", pattern: /glm|z-ai|zai/i },
  { family: "llama", pattern: /llama/i },
  { family: "nemotron", pattern: /nemotron/i },
  { family: "mistral", pattern: /mistral|ministral|codestral|devstral/i },
  { family: "kimi", pattern: /kimi|moonshot/i },
  { family: "minimax", pattern: /minimax/i },
  { family: "grok", pattern: /grok/i },
];

export function modelFamily(model: ModelOption): string {
  const target = `${model.id} ${model.name}`;
  for (const rule of FAMILY_RULES) {
    if (rule.pattern.test(target)) return rule.family;
  }
  return "other";
}

export function filterModels(models: ModelOption[], query: string): ModelOption[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return models;
  return models.filter((m) => {
    const haystack = `${m.id} ${m.name} ${m.providerName} ${m.description} ${m.badge}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function ModelSelector({
  currentModel,
  currentEffort,
  onSelect,
  selectionContext,
  onInherit,
  onClose,
  baseURL = "http://127.0.0.1:8787/v1",
  width = 80,
  height = 24,
  usage,
}: ModelSelectorProps) {
  const rootBase = baseURL.endsWith("/v1") ? baseURL.slice(0, -3) : baseURL;
  const [effort, setEffort] = useState<string>(() => currentEffort || loadPreferredReasoningEffort() || "medium");
  const [models, setModels] = useState<ModelOption[]>(() => liveModelsCache.get(rootBase) ?? []);
  const [isLoadingLive, setIsLoadingLive] = useState<boolean>(() => !liveModelsCache.has(rootBase));
  const [favorites, setFavorites] = useState(loadFavoriteModels);
  const [favoriteError, setFavoriteError] = useState(false);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const favoriteWrite = useRef(false);
  const favoriteList = useMemo(() => favoriteModels(models, favorites), [models, favorites]);
  const [activeCategory, setActiveCategory] = useState<CategoryKey>(() => (favorites.length > 0 ? "favorites" : "auto"));
  const [activeFamily, setActiveFamily] = useState<string>("all");
  const [focusPane, setFocusPane] = useState<"providers" | "families" | "models">("providers");
  const [pendingModel, setPendingModel] = useState<ModelOption | null>(null);
  const [effortIndex, setEffortIndex] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);

  /* Fetch live dynamic models from Neo proxy and local Ollama if available */
  useEffect(() => {
    let isMounted = true;
    const fetchLiveModels = async () => {
      const [remoteResult, localResult, openCodeGoResult] = await Promise.allSettled([
        fetch(`${rootBase}/v1/models`, {
          headers: modelApiHeaders(),
          signal: AbortSignal.timeout(20_000),
        }).then(async (res) => {
          if (!res.ok) return null;
          const json = (await res.json()) as { data?: ModelOption[] };
          return Array.isArray(json.data) && json.data.length > 0 ? json.data : null;
        }),
        fetch("http://127.0.0.1:11434/v1/models", {
          signal: AbortSignal.timeout(1500),
        }).then(async (res) => {
          if (!res.ok) return null;
          const json = (await res.json()) as { data?: Array<{ id?: string }> };
          if (!Array.isArray(json.data)) return null;
          return json.data
            .filter((m): m is { id: string } => typeof m?.id === "string" && m.id.length > 0)
            .map((m): ModelOption => ({
              id: `local/${m.id}`,
              name: `local/${m.id}`,
              description: `${m.id} (local ollama)`,
              category: "local",
              providerName: "local ollama (11434)",
              contextLimit: "32,768 tokens",
              costTier: "zero cost (on-device)",
              rateLimit: "unlimited (hardware)",
              badge: "32k · local",
              speed: "gpu / metal",
            }));
        }),
        fetchOpenCodeGoModels(),
      ]);

      if (!isMounted) return;
      const remoteModels = remoteResult.status === "fulfilled" ? remoteResult.value : null;
      const liveLocalModels = localResult.status === "fulfilled" ? localResult.value : null;
      const liveOpenCodeGoModels = openCodeGoResult.status === "fulfilled" ? openCodeGoResult.value : [];
      const localModels = liveLocalModels && liveLocalModels.length > 0 ? liveLocalModels : [];

      if (remoteModels) {
        const nonLocal = remoteModels.filter(
          (m) => m.category !== "local" && (liveOpenCodeGoModels.length === 0 || !m.id.startsWith("opencode-go/"))
        );
        const combined = [...nonLocal, ...liveOpenCodeGoModels, ...localModels];
        liveModelsCache.set(rootBase, combined);
        setModels(combined);
      } else if (localModels.length > 0 || liveOpenCodeGoModels.length > 0) {
        const fallbackNonLocal = (liveModelsCache.get(rootBase) ?? AVAILABLE_MODELS).filter(
          (m) => m.category !== "local" && (liveOpenCodeGoModels.length === 0 || !m.id.startsWith("opencode-go/"))
        );
        setModels([...fallbackNonLocal, ...liveOpenCodeGoModels, ...localModels]);
      } else if (!liveModelsCache.has(rootBase)) {
        setModels(AVAILABLE_MODELS);
      }
      setIsLoadingLive(false);
    };

    void fetchLiveModels();
    return () => {
      isMounted = false;
    };
  }, [rootBase]);

  const freeModels = useMemo(() => models.filter(isFreeModel), [models]);

  const categoryTabs = useMemo(() => {
    const labels: Record<string, string> = {
      experientiallabs: "experiential labs",
    };
    const counts = new Map<string, number>();
    for (const model of models) {
      counts.set(model.category, (counts.get(model.category) ?? 0) + 1);
    }
    const categories = [...counts.keys()].filter((key) => key !== "auto").sort();
    return [
      { key: "favorites", label: "★ favorites", count: favoriteList.length, num: "" },
      ...(counts.has("auto") ? [{ key: "auto", label: "auto", count: counts.get("auto") ?? 0, num: "" }] : []),
      { key: "free", label: "free", count: freeModels.length, num: "" },
      ...categories.map((key, index) => ({
        key,
        label: labels[key] || key,
        count: counts.get(key) ?? 0,
        num: index < 9 ? String(index + 1) : "",
      })),
    ];
  }, [models, favoriteList.length, freeModels.length]);
  const activeCategoryIndex = Math.max(0, categoryTabs.findIndex((tab) => tab.key === activeCategory));

  const categoryBaseModels = useMemo(() => {
    if (activeCategory === "favorites") return favoriteList;
    if (activeCategory === "free") return freeModels;
    return models.filter((m) => m.category === activeCategory);
  }, [models, activeCategory, favoriteList, freeModels]);

  const useFamilyGrouping = !searchQuery.trim() && activeCategory !== "favorites" && categoryBaseModels.length > 12;

  const familyGroups = useMemo(() => {
    if (!useFamilyGrouping) return [];
    const grouped = new Map<string, ModelOption[]>();
    for (const m of categoryBaseModels) {
      const fam = modelFamily(m);
      const list = grouped.get(fam);
      if (list) list.push(m);
      else grouped.set(fam, [m]);
    }
    const orderedFamilies = [...grouped.entries()].sort((a, b) => {
      if (a[0] === "other") return 1;
      if (b[0] === "other") return -1;
      return b[1].length - a[1].length || a[0].localeCompare(b[0]);
    });
    return [
      { key: "all", label: "all models", count: categoryBaseModels.length, models: categoryBaseModels },
      ...orderedFamilies.map(([key, list]) => ({ key, label: key, count: list.length, models: list })),
    ];
  }, [useFamilyGrouping, categoryBaseModels]);

  const activeFamilyIndex = Math.max(0, familyGroups.findIndex((g) => g.key === activeFamily));

  const tabModels = useMemo(() => {
    if (searchQuery.trim().length > 0) {
      return filterModels(models, searchQuery);
    }
    if (useFamilyGrouping) {
      return familyGroups[activeFamilyIndex]?.models ?? categoryBaseModels;
    }
    return categoryBaseModels;
  }, [models, searchQuery, useFamilyGrouping, familyGroups, activeFamilyIndex, categoryBaseModels]);

  const [selectedIndex, setSelectedIndex] = useState(() => {
    const idx = tabModels.findIndex(
      (m) => m.id === currentModel || (m.id === "flash" && currentModel.includes("flash"))
    );
    return idx >= 0 ? idx : 0;
  });

  const switchTab = (newCat: CategoryKey) => {
    setActiveCategory(newCat);
    setActiveFamily("all");
    setSearchQuery("");
    setIsSearching(false);
    const newTabModels = newCat === "favorites"
      ? favoriteList
      : newCat === "free"
      ? freeModels
      : models.filter((m) => m.category === newCat);
    const idx = newTabModels.findIndex(
      (m) => m.id === currentModel || (m.id === "flash" && currentModel.includes("flash"))
    );
    setSelectedIndex(idx >= 0 ? idx : 0);
  };

  useEffect(() => {
    setSelectedIndex(index => Math.max(0, Math.min(index, tabModels.length - 1)));
  }, [tabModels]);

  const toggleFavorite = async () => {
    const selected = tabModels[selectedIndex] ?? tabModels[0];
    if (!selected || favoriteWrite.current) return;
    const next = favorites.includes(selected.id) ? favorites.filter(id => id !== selected.id) : [...favorites, selected.id];
    favoriteWrite.current = true;
    setSavingFavorite(true);
    setFavoriteError(false);
    try { await saveFavoriteModels(next); setFavorites(next); }
    catch { setFavoriteError(true); }
    finally { favoriteWrite.current = false; setSavingFavorite(false); }
  };

  const cycleEffort = () => {
    const selected = tabModels[selectedIndex] || tabModels[0];
    const supported = selected?.supported_reasoning_efforts || ["low", "medium", "high", "xhigh", "max"];
    const curIdx = supported.indexOf(effort);
    const nextIdx = (curIdx + 1) % supported.length;
    const nextEffort = supported[nextIdx];
    setEffort(nextEffort);
    void savePreferredReasoningEffort(nextEffort).catch(() => {});
  };

  const effortOptionsFor = (m: ModelOption | null | undefined): string[] => {
    const list = m?.supported_reasoning_efforts;
    return list && list.length > 0 ? list : ["low", "medium", "high", "xhigh", "max"];
  };

  const openEffortPrompt = (m: ModelOption) => {
    const options = effortOptionsFor(m);
    const preferred = m.default_reasoning_effort && options.includes(m.default_reasoning_effort)
      ? m.default_reasoning_effort
      : effort;
    const idx = options.indexOf(preferred);
    setIsSearching(false);
    setFocusPane("models");
    setPendingModel(m);
    setEffortIndex(idx >= 0 ? idx : 0);
  };

  const confirmModelWithEffort = (m: ModelOption, chosenEffort: string) => {
    setEffort(chosenEffort);
    void savePreferredReasoningEffort(chosenEffort).catch(() => {});
    onSelect(m.id, chosenEffort);
  };

  useInput((input, key) => {
    if (pendingModel) {
      const options = effortOptionsFor(pendingModel);
      if (key.escape || key.leftArrow || input === "h") {
        setPendingModel(null);
        return;
      }
      if (input === "q" || input === "Q") {
        onClose();
        return;
      }
      if (key.upArrow || input === "k") {
        setEffortIndex((prev) => (prev > 0 ? prev - 1 : options.length - 1));
        return;
      }
      if (key.downArrow || input === "j") {
        setEffortIndex((prev) => (prev < options.length - 1 ? prev + 1 : 0));
        return;
      }
      const num = Number(input);
      if (num >= 1 && num <= options.length) {
        confirmModelWithEffort(pendingModel, options[num - 1]);
        return;
      }
      if (key.return) {
        confirmModelWithEffort(pendingModel, options[effortIndex] ?? effort);
        return;
      }
      return;
    }

    if (isSearching) {
      if (key.escape) {
        if (searchQuery.length > 0) {
          setSearchQuery("");
        }
        setIsSearching(false);
        return;
      }
      if (key.upArrow) {
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, tabModels.length - 1)));
        return;
      }
      if (key.downArrow) {
        setSelectedIndex((prev) => (prev < tabModels.length - 1 ? prev + 1 : 0));
        return;
      }
      if (key.return) {
        const selected = tabModels[selectedIndex];
        if (selected) {
          openEffortPrompt(selected);
        }
        return;
      }
      if (key.backspace || key.delete) {
        if (searchQuery.length > 0) {
          setSearchQuery((prev) => prev.slice(0, -1));
          setSelectedIndex(0);
        } else {
          setIsSearching(false);
        }
        return;
      }
      if (key.ctrl && input.toLowerCase() === "u") {
        setSearchQuery("");
        setSelectedIndex(0);
        return;
      }
      if (input.length >= 1 && !key.ctrl && !key.meta && !input.includes("\x1b")) {
        const clean = input.replace(/[\r\n]/g, "");
        if (clean) {
          setSearchQuery((prev) => prev + clean);
          setSelectedIndex(0);
        }
      }
      return;
    }

    if (input === "/") {
      setIsSearching(true);
      setFocusPane("models");
      setSelectedIndex(0);
      return;
    }

    if (key.escape) {
      if (searchQuery.length > 0) {
        setSearchQuery("");
        return;
      }
      if (focusPane === "models") {
        setFocusPane(useFamilyGrouping ? "families" : "providers");
        return;
      }
      if (focusPane === "families") {
        setFocusPane("providers");
        return;
      }
      onClose();
      return;
    }

    if (
      input.length >= 1 &&
      !key.ctrl &&
      !key.meta &&
      !key.tab &&
      !key.return &&
      !key.upArrow &&
      !key.downArrow &&
      !key.leftArrow &&
      !key.rightArrow &&
      !key.backspace &&
      !key.delete &&
      !input.includes("\x1b")
    ) {
      const clean = input.replace(/[\r\n]/g, "");
      if (clean && /[a-zA-Z0-9._:/-]/.test(clean)) {
        setIsSearching(true);
        setFocusPane("models");
        setSearchQuery((prev) => prev + clean);
        setSelectedIndex(0);
        return;
      }
    }

    const section = categoryTabs.find(tab => tab.num && tab.num === input);
    if (section) {
      switchTab(section.key);
      const nextCount = section.key === "favorites"
        ? favoriteList.length
        : section.key === "free"
        ? freeModels.length
        : models.filter((m) => m.category === section.key).length;
      setFocusPane(section.key !== "favorites" && nextCount > 12 ? "families" : "models");
      return;
    }
    if (input === "0" && onInherit) { onInherit(); return; }

    if (focusPane === "providers") {
      if (key.upArrow || input === "k") {
        const prevIdx = (activeCategoryIndex - 1 + categoryTabs.length) % categoryTabs.length;
        switchTab(categoryTabs[prevIdx].key);
        return;
      }
      if (key.downArrow || input === "j") {
        const nextIdx = (activeCategoryIndex + 1) % categoryTabs.length;
        switchTab(categoryTabs[nextIdx].key);
        return;
      }
      if (key.rightArrow || key.return || key.tab || input === "l") {
        if (useFamilyGrouping && familyGroups.length > 0) {
          setFocusPane("families");
        } else if (tabModels.length > 0) {
          setFocusPane("models");
        }
        return;
      }
      return;
    }

    if (focusPane === "families") {
      if (key.leftArrow || input === "h") {
        setFocusPane("providers");
        return;
      }
      if (key.upArrow || input === "k") {
        const prevIdx = (activeFamilyIndex - 1 + familyGroups.length) % familyGroups.length;
        setActiveFamily(familyGroups[prevIdx].key);
        setSelectedIndex(0);
        return;
      }
      if (key.downArrow || input === "j") {
        const nextIdx = (activeFamilyIndex + 1) % familyGroups.length;
        setActiveFamily(familyGroups[nextIdx].key);
        setSelectedIndex(0);
        return;
      }
      if (key.rightArrow || key.return || key.tab || input === "l") {
        setFocusPane("models");
        setSelectedIndex(0);
        return;
      }
      return;
    }

    /* focusPane === "models" */
    if (key.leftArrow || key.tab || input === "h") {
      setFocusPane(useFamilyGrouping ? "families" : "providers");
      return;
    }

    if (key.upArrow || input === "k") {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, tabModels.length - 1)));
      return;
    }
    if (key.downArrow || input === "j") {
      setSelectedIndex((prev) => (prev < tabModels.length - 1 ? prev + 1 : 0));
      return;
    }

    /* Activate selected model -> prompt for effort */
    if (key.return) {
      const selected = tabModels[selectedIndex];
      if (selected) {
        openEffortPrompt(selected);
      }
      return;
    }
  });

  const selectedModel = tabModels[selectedIndex] || tabModels[0];
  const isActive = (m?: ModelOption) => Boolean(m && (m.id === currentModel || (m.id === "flash" && currentModel.includes("flash"))));
  const selectedIsActive = isActive(selectedModel);
  const modelUsage = selectedModel ? usage?.byModel?.[selectedModel.id] : undefined;

  return (
    <Modal
      title={selectionContext ? "worker model" : "model"}
      context={selectionContext ? `${selectionContext} · using ${currentModel}` : `using ${currentModel}`}
      width={width}
      height={height}
      hints={pendingModel ? [
        { keys: "↑↓", label: "effort" },
        { keys: "1-5/enter", label: "confirm" },
        { keys: "←/esc", label: "back" },
      ] : [
        { keys: "type", label: "search" },
        { keys: "↑↓", label: "move" },
        ...(focusPane === "providers"
          ? [{ keys: "→/enter", label: "open" }]
          : focusPane === "families"
          ? [{ keys: "←", label: "providers" }, { keys: "→/enter", label: "expand" }]
          : [{ keys: "←", label: useFamilyGrouping ? "families" : "providers" }, { keys: "enter", label: "select" }]),
        ...(onInherit ? [{ keys: "0", label: "inherit main" }] : []),
        { keys: "esc", label: isSearching || searchQuery ? "clear" : focusPane === "providers" ? "close" : "back" },
      ]}
    >
      {({ width: w, height: h }) => {
        const detailHeight = 2;
        const splitHeight = Math.max(4, h - 1 - detailHeight);
        const showFullModelId = Boolean(searchQuery.trim()) || activeCategory === "favorites" || activeCategory === "free";
        const showingFamiliesPane = useFamilyGrouping && focusPane !== "models";
        const providerLabel = categoryTabs[activeCategoryIndex]?.label ?? activeCategory;
        const familyLabel = familyGroups[activeFamilyIndex]?.label ?? activeFamily;
        return (
        <>
          <Box height={1} width={w} flexDirection="row" justifyContent="space-between" flexShrink={0} overflow="hidden">
            {isSearching || searchQuery ? (
              <>
                <Text wrap="truncate-end">
                  <Text color={theme.accentBright} bold>/ </Text>
                  <Text color={theme.text}>{searchQuery}</Text>
                  {isSearching ? <Text backgroundColor={theme.text} color={theme.bg}> </Text> : null}
                  {!searchQuery ? <Text color={theme.muted}> type to search all models…</Text> : null}
                </Text>
                <Text color={theme.muted}>
                  {`${tabModels.length} ${tabModels.length === 1 ? "match" : "matches"} · esc clear`}
                </Text>
              </>
            ) : (
              <>
                <Text color={theme.border} wrap="truncate-end">
                  {isLoadingLive ? "loading models from neo…" : `/ search all models (${models.length})`}
                </Text>
                <Text color={theme.muted} wrap="truncate-end">
                  {pendingModel
                    ? `select reasoning effort for ${shortModelName(pendingModel)}`
                    : focusPane === "providers"
                    ? `${categoryTabs.length} providers · →/enter to open`
                    : showingFamiliesPane
                    ? `${providerLabel} · ${familyGroups.length - 1} families · →/enter`
                    : useFamilyGrouping
                    ? `${providerLabel} › ${familyLabel} (${tabModels.length})`
                    : `${providerLabel} (${tabModels.length})`}
                </Text>
              </>
            )}
          </Box>
          <Split
            width={w}
            height={splitHeight}
            ratio={0.28}
            minLeft={22}
            left={(lw) => (
              <RowList
                height={splitHeight}
                rows={categoryTabs.map((tab, idx) => {
                  const isCurrent = idx === activeCategoryIndex;
                  const isSelectedRow = focusPane === "providers" && isCurrent;
                  return {
                    key: tab.key,
                    focus: isCurrent,
                    node: (
                      <ListRow
                        label={tab.label}
                        value={String(tab.count)}
                        valueColor={isCurrent ? theme.accentBright : theme.muted}
                        icon={isSelectedRow ? " " : isCurrent ? "●" : " "}
                        iconColor={theme.accentBright}
                        selected={isSelectedRow}
                        width={lw}
                      />
                    ),
                  };
                })}
              />
            )}
            right={(rw, rh) => pendingModel ? (() => {
              const options = effortOptionsFor(pendingModel);
              const effortDesc: Record<string, string> = {
                none: "no reasoning tokens",
                minimal: "minimal thinking",
                low: "fast · light thinking",
                medium: "balanced default",
                high: "deep reasoning",
                xhigh: "extra high reasoning budget",
                max: "maximum reasoning budget",
              };
              return (
                <RowList
                  height={rh}
                  rows={options.map((opt, idx) => {
                    const isCurrentEffort = opt === effort;
                    return {
                      key: opt,
                      focus: idx === effortIndex,
                      node: (
                        <ListRow
                          label={`${idx + 1}. ${opt}`}
                          value={isCurrentEffort ? `${effortDesc[opt] ?? "reasoning effort"} · current` : (effortDesc[opt] ?? "reasoning effort")}
                          valueColor={isCurrentEffort ? theme.accentBright : theme.muted}
                          icon={isCurrentEffort ? "●" : " "}
                          iconColor={theme.accentBright}
                          selected={idx === effortIndex}
                          width={rw}
                        />
                      ),
                    };
                  })}
                />
              );
            })() : showingFamiliesPane ? (
              <RowList
                height={rh}
                rows={familyGroups.map((group, idx) => {
                  const isCurrent = idx === activeFamilyIndex;
                  const isSelectedRow = focusPane === "families" && isCurrent;
                  return {
                    key: group.key,
                    focus: isCurrent,
                    node: (
                      <ListRow
                        label={group.label}
                        value={`${group.count} models`}
                        valueColor={isCurrent ? theme.accentBright : theme.muted}
                        icon={isSelectedRow ? " " : " "}
                        iconColor={theme.accentBright}
                        selected={isSelectedRow}
                        width={rw}
                      />
                    ),
                  };
                })}
              />
            ) : tabModels.length === 0 ? (
              <Lines height={rh}>
                <Text color={theme.text} bold>
                  {isLoadingLive
                    ? "Loading models from Neo"
                    : searchQuery
                    ? "No matching models"
                    : activeCategory === "free"
                    ? "No free models found"
                    : "No favorites yet"}
                </Text>
                <Text color={theme.muted}>
                  {isLoadingLive
                    ? "Fetching live model catalog from your Neo gateway..."
                    : searchQuery
                    ? `No models matched "${searchQuery}".`
                    : activeCategory === "free"
                    ? "Check your Neo gateway providers or press / to search."
                    : "Open a provider on the left and press f to star a model."}
                </Text>
                {!isLoadingLive && searchQuery ? (
                  <Text color={theme.muted}>Press esc to clear search.</Text>
                ) : null}
              </Lines>
            ) : (
              <RowList
                height={rh}
                rows={tabModels.map((m, idx) => {
                  const active = isActive(m);
                  const isSelectedRow = focusPane === "models" && idx === selectedIndex;
                  return {
                    key: m.id,
                    focus: idx === selectedIndex,
                    node: (
                      <ListRow
                        label={showFullModelId ? m.id : shortModelName(m)}
                        value={active ? `${contextBadge(m)} · active` : contextBadge(m)}
                        valueColor={active ? theme.accentBright : theme.muted}
                        icon={favorites.includes(m.id) ? "★" : active ? "●" : " "}
                        iconColor={theme.accentBright}
                        selected={isSelectedRow}
                        width={rw}
                      />
                    ),
                  };
                })}
              />
            )}
          />
          <Box flexDirection="column" height={detailHeight} width={w} flexShrink={0} overflow="hidden">
            {selectedModel ? (
              <>
                <Text wrap="truncate-end">
                  <Text bold color={selectedIsActive ? theme.accentBright : theme.text}>
                    {selectedModel.id}
                  </Text>
                  <Text color={theme.borderSubtle}> · </Text>
                  <Text color={theme.muted}>{selectedModel.providerName}</Text>
                  <Text color={theme.borderSubtle}> · </Text>
                  <Text color={theme.muted}>{selectedModel.contextLimit}</Text>
                  <Text color={theme.borderSubtle}> · </Text>
                  <Text color={theme.muted}>{`effort: ${effort}`}</Text>
                  {modelUsage ? (
                    <>
                      <Text color={theme.borderSubtle}> · </Text>
                      <Text color={theme.secondary}>{`${formatTokens(modelUsage.totalTokens)} tok`}</Text>
                    </>
                  ) : null}
                  {favoriteError ? (
                    <Text color={theme.error}> · save failed</Text>
                  ) : savingFavorite ? (
                    <Text color={theme.muted}> · saving★</Text>
                  ) : null}
                </Text>
                <Text color={theme.muted} wrap="truncate-end">
                  {truncateCells(`${selectedModel.costTier} · ${selectedModel.description}`, w)}
                </Text>
              </>
            ) : null}
          </Box>
        </>
        );
      }}
    </Modal>
  );
}

function shortModelName(m: ModelOption): string {
  const prefix = `${m.category}/`;
  return m.id.startsWith(prefix) ? m.id.slice(prefix.length) : m.id;
}

function contextBadge(m: ModelOption): string {
  const first = m.badge.split("·")[0]?.trim();
  return first ? first.toUpperCase() : m.badge;
}
