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

export interface ModelOption {
  id: string;
  name: string;
  description: string;
  category: "claude" | "codex" | "antigravity" | "local" | "cloud" | "opencode" | "nvidia" | "orcarouter" | "electronhub" | "numes" | "zro";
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
  const [effort, setEffort] = useState<string>(() => currentEffort || loadPreferredReasoningEffort() || "medium");
  const [models, setModels] = useState<ModelOption[]>(AVAILABLE_MODELS);
  const [favorites, setFavorites] = useState(loadFavoriteModels);
  const [favoriteError, setFavoriteError] = useState(false);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const favoriteWrite = useRef(false);
  const favoriteList = useMemo(() => favoriteModels(models, favorites), [models, favorites]);
  const [activeCategory, setActiveCategory] = useState<CategoryKey>("favorites");
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearching, setIsSearching] = useState(false);

  /* Fetch live dynamic models from Neo proxy if available */
  useEffect(() => {
    let isMounted = true;
    const fetchLiveModels = async () => {
      try {
        const rootBase = baseURL.endsWith("/v1") ? baseURL.slice(0, -3) : baseURL;
        const res = await fetch(`${rootBase}/v1/models`, {
          headers: modelApiHeaders(),
          signal: AbortSignal.timeout(20_000),
        });
        if (res.ok) {
          const json = (await res.json()) as { data?: ModelOption[] };
          if (Array.isArray(json.data) && json.data.length > 0 && isMounted) {
            setModels(json.data);
          }
        }
      } catch {}
    };

    fetchLiveModels();
    return () => {
      isMounted = false;
    };
  }, [baseURL]);

  const categoryTabs = useMemo(() => {
    const labels: Record<string, string> = {
      antigravity: "antigravity", bazaarlink: "bazaarlink", claude: "claude", codex: "codex",
      cloud: "cloud", electronhub: "electronhub", fortytwo: "fortytwo", local: "local",
      nvidia: "nvidia", numes: "numes", opencode: "opencode", openference: "openference",
      orcarouter: "orcarouter", packet: "packet", sandbase: "sandbase", tokenharbor: "tokenharbor",
      tokenrouter: "tokenrouter", unorouter: "unorouter", experientiallabs: "experiential labs",
    };
    const categories = [...new Set(models.map((model) => model.category))].sort();
    return [
      { key: "favorites", label: "★ favorites", num: "" },
      ...categories.map((key, index) => ({ key, label: labels[key] || key, num: index < 9 ? String(index + 1) : "" })),
    ];
  }, [models]);
  const activeCategoryIndex = Math.max(0, categoryTabs.findIndex((tab) => tab.key === activeCategory));
  const visibleCategoryStart = Math.min(Math.max(0, activeCategoryIndex - 2), Math.max(0, categoryTabs.length - 5));
  const visibleCategoryTabs = categoryTabs.slice(visibleCategoryStart, visibleCategoryStart + 5);

  const tabModels = useMemo(() => {
    if (searchQuery.trim().length > 0) {
      return filterModels(models, searchQuery);
    }
    if (activeCategory === "favorites") return favoriteList;
    const filtered = models.filter((m) => m.category === activeCategory);
    return filtered.length > 0 ? filtered : models;
  }, [models, activeCategory, favoriteList, searchQuery]);

  const [selectedIndex, setSelectedIndex] = useState(() => {
    const idx = tabModels.findIndex(
      (m) => m.id === currentModel || (m.id === "flash" && currentModel.includes("flash"))
    );
    return idx >= 0 ? idx : 0;
  });

  const switchTab = (newCat: CategoryKey) => {
    setActiveCategory(newCat);
    const newTabModels = newCat === "favorites" ? favoriteList : models.filter((m) => m.category === newCat);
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

  useInput((input, key) => {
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
          onSelect(selected.id, effort);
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
      setSelectedIndex(0);
      return;
    }

    if (key.escape) {
      if (searchQuery.length > 0) {
        setSearchQuery("");
        return;
      }
      onClose();
      return;
    }
    if (input === "q" || input === "Q") {
      onClose();
      return;
    }

    if (input === "e" || input === "E") { cycleEffort(); return; }
    if (input === "f" || input === "F") { void toggleFavorite(); return; }
    const section = categoryTabs.find(tab => tab.num === input);
    if (section) { switchTab(section.key); return; }
    if (input === "0" && onInherit) { onInherit(); return; }

    /* Cycle tabs with Tab, Right Arrow, Left Arrow */
    if (key.tab || key.rightArrow || input === "l") {
      const nextIdx = (activeCategoryIndex + 1) % categoryTabs.length;
      switchTab(categoryTabs[nextIdx].key);
      return;
    }
    if (key.leftArrow || input === "h") {
      const prevIdx = (activeCategoryIndex - 1 + categoryTabs.length) % categoryTabs.length;
      switchTab(categoryTabs[prevIdx].key);
      return;
    }

    /* Move up and down within active tab */
    if (key.upArrow || input === "k") {
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : Math.max(0, tabModels.length - 1)));
      return;
    }
    if (key.downArrow || input === "j") {
      setSelectedIndex((prev) => (prev < tabModels.length - 1 ? prev + 1 : 0));
      return;
    }

    /* Activate selected model */
    if (key.return) {
      const selected = tabModels[selectedIndex];
      if (selected) {
        onSelect(selected.id, effort);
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
      hints={[
        { keys: "/", label: "search" },
        { keys: "1-9 ←→", label: "section" },
        { keys: "f", label: "favorite" },
        { keys: "↑↓", label: "move" },
        { keys: "enter", label: "use model" },
        ...(onInherit ? [{ keys: "0", label: "inherit main" }] : []),
        { keys: "esc", label: "close" },
      ]}
    >
      {({ width: w, height: h }) => (
        <>
          <Box height={1} flexShrink={0}>
            <Tabs
              tabs={visibleCategoryTabs.map((t) => ({ label: t.label }))}
              active={activeCategoryIndex - visibleCategoryStart}
            />
          </Box>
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
              <Text color={theme.border} wrap="truncate-end">
                {`/ search all models (${models.length})`}
              </Text>
            )}
          </Box>
          <Split
            width={w}
            height={Math.max(3, h - 2)}
            left={(lw) => (
              <RowList
                height={Math.max(3, h - 2)}
                rows={tabModels.map((m, idx) => {
                  const active = isActive(m);
                  return {
                    key: m.id,
                    focus: idx === selectedIndex,
                    node: (
                      <ListRow
                        label={shortModelName(m)}
                        value={active ? `${contextBadge(m)} · active` : contextBadge(m)}
                        valueColor={active ? theme.accentBright : theme.muted}
                        icon={favorites.includes(m.id) ? "★" : active ? "●" : " "}
                        iconColor={theme.accentBright}
                        selected={idx === selectedIndex}
                        width={lw}
                      />
                    ),
                  };
                })}
              />
            )}
            right={(rw, rh) => !selectedModel ? (
              <Lines height={rh}>
                <Text color={theme.text} bold>{searchQuery ? "No matching models" : "No favorites yet"}</Text>
                <Text color={theme.muted}>{searchQuery ? `No models matched "${searchQuery}".` : "Choose a provider with 2–7."}</Text>
                <Text color={theme.muted}>{searchQuery ? "Press esc to clear search." : "Highlight a model and press f to save it."}</Text>
              </Lines>
            ) : (
              <Lines height={rh}>
                <Text bold color={theme.text}>
                  {truncateCells(selectedModel.id, rw)}
                </Text>
                {wrapWords(selectedModel.description, rw).map((line) => (
                  <Text color={theme.muted}>{line}</Text>
                ))}
                <Blank />
                <Text color={favoriteError ? theme.error : theme.muted}>{favoriteError ? "Could not save favorites · press f to retry" : savingFavorite ? "Saving favorite…" : favorites.includes(selectedModel.id) ? "★ favorite · f removes" : "f adds to favorites"}</Text>
                {selectedIsActive ? <StatusValue status="active" detail="used for new tasks" width={rw} /> : null}
                <KeyValue k="provider" v={selectedModel.providerName} width={rw} />
                <KeyValue k="effort" v={`${effort} · [e] cycle`} width={rw} />
                <KeyValue k="context" v={selectedModel.contextLimit} width={rw} />
                {selectedModel.max_tokens ? <KeyValue k="max output" v={`${selectedModel.max_tokens.toLocaleString()} tokens`} width={rw} /> : null}
                {selectedModel.input_modalities?.length ? <KeyValue k="input" v={selectedModel.input_modalities.join(", ")} width={rw} /> : null}
                {selectedModel.output_modalities?.length ? <KeyValue k="output" v={selectedModel.output_modalities.join(", ")} width={rw} /> : null}
                {selectedModel.endpoint_capabilities?.length ? <KeyValue k="capabilities" v={selectedModel.endpoint_capabilities.join(", ")} width={rw} /> : null}
                {selectedModel.supported_parameters?.length ? <KeyValue k="parameters" v={selectedModel.supported_parameters.join(", ")} width={rw} /> : null}
                <KeyValue k="speed" v={selectedModel.speed} width={rw} />
                <KeyValue k="cost" v={selectedModel.costTier} width={rw} />
                <KeyValue k="limits" v={selectedModel.rateLimit} width={rw} />
                {modelUsage ? (
                  <KeyValue
                    k="this session"
                    v={`${formatTokens(modelUsage.totalTokens)} tokens (${formatTokens(modelUsage.promptTokens)} in · ${formatTokens(modelUsage.completionTokens)} out)`}
                    width={rw}
                  />
                ) : null}
                <Blank />
                <Callout
                  text={selectedIsActive ? "this is the current model" : "enter switches to this model"}
                  tone={selectedIsActive ? "muted" : "accent"}
                  width={rw}
                />
              </Lines>
            )}
          />
        </>
      )}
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
