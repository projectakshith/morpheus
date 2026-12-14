export type ProviderKey =
  | "claude"
  | "codex"
  | "antigravity"
  | "local"
  | "cloud"
  | "opencode"
  | "nvidia"
  | "orcarouter"
  | "electronhub"
  | "numes"
  | "zro"
  | "auto"
  | "bazaarlink"
  | "fortytwo"
  | "packet"
  | "oneai"
  | "sandbase"
  | "openference"
  | "unorouter"
  | "tokenrouter"
  | "experientiallabs"
  | "tokenharbor"
  | "milionseek"
  | (string & {});

export const PROVIDERS: Array<{ key: ProviderKey; label: string }> = [
  { key: "claude", label: "claude" },
  { key: "codex", label: "codex" },
  { key: "antigravity", label: "antigravity" },
  { key: "local", label: "local" },
  { key: "cloud", label: "openrouter" },
  { key: "opencode", label: "opencode" },
  { key: "nvidia", label: "nvidia nim" },
  { key: "orcarouter", label: "orcarouter" },
  { key: "electronhub", label: "electronhub" },
  { key: "numes", label: "numes" },
  { key: "zro", label: "zro" },
];

export function providerLabel(key: ProviderKey): string {
  return PROVIDERS.find((p) => p.key === key)?.label ?? key;
}

export function providerOf(modelId: string, catalog?: Array<{ id: string; category: ProviderKey }>): ProviderKey {
  const match = catalog?.find((m) => m.id === modelId);
  if (match) return match.category;
  if (modelId.startsWith("claude/")) return "claude";
  if (modelId.startsWith("codex/")) return "codex";
  if (modelId.startsWith("local/")) return "local";
  if (modelId.startsWith("cloud/")) return "cloud";
  if (modelId.startsWith("opencode/") || modelId.startsWith("opencode-go/")) return "opencode";
  if (modelId.startsWith("nim/")) return "nvidia";
  if (modelId.startsWith("orcarouter/")) return "orcarouter";
  if (modelId.startsWith("electronhub/")) return "electronhub";
  if (modelId.startsWith("numes/")) return "numes";
  if (modelId.startsWith("zro/")) return "zro";
  return "antigravity";
}
