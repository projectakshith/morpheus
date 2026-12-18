import { getOpenCodeApiKey, isOpenCodeGoModel } from "../provider/opencodeGo";

export async function checkProviderAuth(model: string, baseURL?: string): Promise<string | null> {
  try {
    if (isOpenCodeGoModel(model)) {
      if (getOpenCodeApiKey()) return null;
      return `## Authentication Required for OpenCode Go\n\nOPENCODE_API_KEY is not configured locally.\n\n*Set \`OPENCODE_API_KEY=oc_sk_...\` in \`~/.morpheus/.env\`.*`;
    }
    const neoBase = baseURL || "http://127.0.0.1:8787/v1";
    let providerId = "antigravity";
    if (model.startsWith("opencode/") || model.startsWith("opencode-go/")) {
      providerId = "opencode";
    } else if (
      model.startsWith("cloud/") ||
      model.startsWith("openrouter/") ||
      model.includes("space-bunny") ||
      model.includes("deepseek")
    ) {
      providerId = "openrouter";
    } else if (model.startsWith("local/") || model.includes("llama") || model.includes("qwen")) {
      providerId = "local";
    }

    const statusUrl = neoBase.endsWith("/v1")
      ? `${neoBase}/auth/status?provider=${providerId}`
      : `${neoBase}/v1/auth/status?provider=${providerId}`;

    const checkRes = await fetch(statusUrl, { signal: AbortSignal.timeout(800) });
    if (!checkRes.ok) return null;
    const authData = (await checkRes.json()) as { authenticated?: boolean; error?: string; name?: string };
    if (authData.authenticated !== false) return null;

    let fixHint = "";
    if (providerId === "openrouter") {
      fixHint = "Run `/login openrouter <api-key>` to configure your OpenRouter key.";
    } else if (providerId === "antigravity") {
      fixHint = "Run `/login antigravity` to authenticate via Google OAuth.";
    } else if (providerId === "local") {
      fixHint = "Ensure Ollama is running (`ollama serve`) or run `/login local`.";
    } else if (providerId === "opencode") {
      fixHint = "Create an OpenCode Console API key and run `/login opencode <api-key>`. Console OAuth is for MCP, not inference.";
    }
    return `## Authentication Required for ${authData.name || providerId}\n\n${authData.error || "Provider is not authenticated."}\n\n*${fixHint}*`;
  } catch {
    return null;
  }
}
