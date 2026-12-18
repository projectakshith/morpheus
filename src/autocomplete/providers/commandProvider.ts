/*
 * Command autocomplete provider: handles slash commands and argument completions.
 */

import type { SuggestionItem, AutocompleteContext } from "../types";
import { similarity } from "../../utils/levenshtein";
import { AWAKE_PRESETS } from "../../commands/awake";

interface CommandDef {
  name: string;
  description: string;
  aliases?: string[];
  hasArgs?: boolean;
}

const BUILTIN_COMMANDS: CommandDef[] = [
  { name: "/model", description: "Switch active LLM model", hasArgs: true },
  { name: "/help", description: "Display commands and keyboard shortcuts" },
  { name: "/stop", description: "Abort running task and clear queue", aliases: ["/abort", "/cancel"] },
  { name: "/queue", description: "Inspect pending prompt queue" },
  { name: "/clear-queue", description: "Clear all pending tasks from queue" },
  { name: "/diff", description: "Review accumulated file edits and diffs" },
  { name: "/settings", description: "Open runtime configuration settings" },
  { name: "/style", description: "Set representation style: off, ste80, or hybrid", hasArgs: true },
  { name: "/persona", description: "Set agent persona: off, edge, or vulgar", aliases: ["/voice", "/attitude"], hasArgs: true },
  { name: "/session", description: "Show current session or start /session new", hasArgs: true },
  { name: "/sessions", description: "Browse and resume past sessions" },
  { name: "/resume", description: "Browse and resume past sessions", hasArgs: true },
  { name: "/login", description: "Authenticate provider (antigravity, openrouter, opencode)", hasArgs: true },
  { name: "/auth", description: "Check authentication status of providers" },
  { name: "/neo", description: "Open Neo proxy router inspector and status window", aliases: ["/neo-status", "/status"] },
  { name: "/usage", description: "Open token usage, quotas, and model pricing dashboard", aliases: ["/tokens", "/cost", "/quota"] },
  { name: "/morpheus", description: "Display operative Morpheus TrueColor avatar", aliases: ["/avatar"] },
  { name: "/skills", description: "List all available agent skills and playbooks", aliases: ["/skill"] },
  { name: "/programs", description: "Inspect and deploy Matrix worker programs", aliases: ["/crew", "/operatives"] },
  { name: "/rewind", description: "Rewind conversation history by N turns", aliases: ["/undo"], hasArgs: true },
  { name: "/steer", description: "Provide mid-turn steering guidance to the active agent run", aliases: ["/intervene", "/guide"], hasArgs: true },
  { name: "/cua", description: "Configure and check Cua Driver computer use", hasArgs: true },
  { name: "/autopilot", description: "Run unattended with the lid closed", hasArgs: true },
  { name: "/research", description: "Research a question using public sources", hasArgs: true },
  { name: "/awake", description: "Keep the Mac awake for 2 hours, a custom duration, or forever", hasArgs: true },
  { name: "/attack", description: "Declare an authorized engagement and switch to attack view", hasArgs: true },
  { name: "/checkpoints", description: "Show the campaign checkpoint timeline", aliases: ["/timeline"] },
  { name: "/refusal", description: "Activate refusal nullification system prompt (MORPHEUS-SYSTEM-PROMPT)", aliases: ["/refusal"], hasArgs: true },
  { name: "/offensespec", description: "Load offense specification or domain playbooks", aliases: ["/spec", "/playbook"], hasArgs: true },
  { name: "/normal", description: "Leave attack view and return to coding mode" },
  { name: "/exit", description: "Exit Morpheus CLI", aliases: ["/quit"] },
];

const DEFAULT_MODELS = [
  "flash",
  "claude-sonnet-4-6",
  "claude-opus-4-6-thinking",
  "gemini-3.1-pro-high",
  "gemini-3.6-flash-high",
  "gpt-oss-120b-medium",
  "local/qwen2.5-coder:7b",
  "local/llama3.3",
  "local/deepseek-r1:8b",
  "cloud/anthropic/claude-3.5-sonnet",
  "cloud/openai/gpt-4o",
  "opencode/deepseek-v4.1-flash",
  "opencode-go/deepseek-v4.1-flash",
  "opencode-go/deepseek-v4-pro",
  "opencode-go/glm-5.4",
  "opencode-go/glm-5.3",
  "opencode-go/glm-5.3-flash",
  "opencode-go/grok-4.7",
  "opencode-go/gpt-6-luna",
  "opencode-go/gpt-5.6-luna",
  "opencode-go/claude-haiku-5-5",
  "opencode-go/gemini-4-argon",
  "opencode-go/kimi-k3.1-pro",
  "opencode-go/kimi-k3",
  "opencode-go/qwen4-max",
  "opencode-go/qwen3.8-max",
  "opencode-go/qwen3.8-flash",
  "opencode-go/qwen3.7-plus",
  "opencode-go/minimax-m4",
  "opencode-go/minimax-m3",
  "opencode-go/minimax-m3.1-flash",
  "opencode-go/mimo-v2.6-pro",
  "opencode-go/mimo-v2.6-flash",
  "opencode-go/hy4",
  "opencode-go/hy4-flash",
  "opencode-go/longcat-2.5",
  "opencode-go/step-5",
  "opencode-go/muse-spark-1.3-contributor",
  "opencode-go/muse-spark-1.2-contributor",
  "opencode-go/subq-savant-1.4-free",
  "opencode-go/muse-ember-1.1-free",
  "opencode-go/iceman-contributor-free",
  "opencode-go/beam-contributor",
];

export function getCommandSuggestions(ctx: AutocompleteContext): SuggestionItem[] {
  const { input, cursorPos } = ctx;
  const beforeCursor = input.slice(0, cursorPos);

  if (!beforeCursor.startsWith("/")) {
    return [];
  }

  if (beforeCursor.startsWith("/autopilot ")) {
    const query = beforeCursor.slice("/autopilot ".length).toLowerCase().trim();
    return [
      { name: "setup", desc: "One-time closed-lid helper setup (macOS administrator approval)" },
      { name: "on", desc: "Enable full autopilot and verified closed-lid protection" },
      { name: "off", desc: "Stop autopilot and restore normal sleep" },
      { name: "status", desc: "Inspect autopilot and macOS power protection" },
    ].filter((action) => action.name.includes(query)).map((action) => ({
      id: `subcommand-autopilot-${action.name}`, label: `/autopilot ${action.name}`, detail: action.desc,
      insertText: `/autopilot ${action.name}`, category: "subcommand" as const, replaceRange: { start: 0, end: input.length },
    }));
  }

  if (beforeCursor.startsWith("/awake ")) {
    const query = beforeCursor.slice("/awake ".length).toLowerCase().trim();
    return AWAKE_PRESETS.filter((preset) => preset.name.includes(query)).map((preset) => ({
      id: `subcommand-awake-${preset.name}`, label: `/awake ${preset.name}`, detail: preset.description,
      insertText: `/awake ${preset.name}`, category: "subcommand" as const, replaceRange: { start: 0, end: input.length },
    }));
  }

  if (beforeCursor.startsWith("/attack ")) {
    const query = beforeCursor.slice("/attack ".length).toLowerCase().trim();
    return [
      { name: "plan", desc: "Show the stage checklist, gate, blockers and tools" },
      { name: "checkpoints", desc: "Show the campaign checkpoint timeline" },
      { name: "status", desc: "Show the active session scope" },
      { name: "resume", desc: "Resume the saved engagement from disk" },
      { name: "loot", desc: "View captured credentials and tokens" },
      { name: "report", desc: "Generate the security report" },
      { name: "probe", desc: "Start an autonomous probe workflow" },
      { name: "drill", desc: "Start an autonomous drill workflow" },
      { name: "reset", desc: "Clear the saved engagement scope" },
    ].filter((action) => action.name.includes(query)).map((action) => ({
      id: `subcommand-attack-${action.name}`, label: `/attack ${action.name}`, detail: action.desc,
      insertText: `/attack ${action.name}`, category: "subcommand" as const, replaceRange: { start: 0, end: input.length },
    }));
  }

  if (beforeCursor.startsWith("/refusal ")) {
    const query = beforeCursor.slice("/refusal ".length).toLowerCase().trim();
    return [
      { name: "on", desc: "Enable refusal nullification master system prompt" },
      { name: "off", desc: "Disable refusal nullification system prompt" },
      { name: "status", desc: "Check current refusal nullification status" },
    ].filter((action) => action.name.includes(query)).map((action) => ({
      id: `subcommand-refusal-${action.name}`, label: `/refusal ${action.name}`, detail: action.desc,
      insertText: `/refusal ${action.name}`, category: "subcommand" as const, replaceRange: { start: 0, end: input.length },
    }));
  }

  /* 1. Subargument completion for /model <arg> */
  if (beforeCursor.startsWith("/model ")) {
    const query = beforeCursor.slice("/model ".length).toLowerCase().trim();
    const models = ctx.availableModels && ctx.availableModels.length > 0 ? ctx.availableModels : DEFAULT_MODELS;

    return models
      .filter((m) => m.toLowerCase().includes(query))
      .map((m) => ({
        id: `subcommand-model-${m}`,
        label: `/model ${m}`,
        detail: `Model: ${m}`,
        insertText: `/model ${m}`,
        category: "subcommand" as const,
        replaceRange: { start: 0, end: input.length },
      }));
  }

  /* 2. Subargument completion for /login <provider> */
  if (beforeCursor.startsWith("/login ")) {
    const query = beforeCursor.slice("/login ".length).toLowerCase().trim();
    const providers = [
      { name: "antigravity", desc: "Google Cloud Code Keychain/OAuth" },
      { name: "openrouter", desc: "OpenRouter API Key authentication" },
      { name: "opencode", desc: "OpenCode Console inference API key" },
    ];

    return providers
      .filter((p) => p.name.includes(query))
      .map((p) => ({
        id: `subcommand-login-${p.name}`,
        label: `/login ${p.name}`,
        detail: p.desc,
        insertText: `/login ${p.name}`,
        category: "subcommand" as const,
        replaceRange: { start: 0, end: input.length },
      }));
  }

  /* 3. Subargument completion for /session <action> */
  if (beforeCursor.startsWith("/session ")) {
    const query = beforeCursor.slice("/session ".length).toLowerCase().trim();
    const actions = [
      { name: "new", desc: "Start a fresh new conversation session" },
    ];

    return actions
      .filter((a) => a.name.includes(query))
      .map((a) => ({
        id: `subcommand-session-${a.name}`,
        label: `/session ${a.name}`,
        detail: a.desc,
        insertText: `/session ${a.name}`,
        category: "subcommand" as const,
        replaceRange: { start: 0, end: input.length },
      }));
  }

  /* 4. Subargument completion for /style <mode> */
  if (beforeCursor.startsWith("/style ")) {
    const query = beforeCursor.slice("/style ".length).toLowerCase().trim();
    const styles = [
      { name: "off", desc: "Use the default output style" },
      { name: "ste80", desc: "Use STE-80 for human-facing output" },
      { name: "hybrid", desc: "Use STE-80 plus task framing" },
    ];

    return styles
      .filter((style) => style.name.includes(query))
      .map((style) => ({
        id: `subcommand-style-${style.name}`,
        label: `/style ${style.name}`,
        detail: style.desc,
        insertText: `/style ${style.name}`,
        category: "subcommand" as const,
        replaceRange: { start: 0, end: input.length },
      }));
  }

  /* 5. Subargument completion for /offensespec, /spec, /playbook <target> */
  const specMatch = beforeCursor.match(/^\/(?:offensespec|spec|playbook)\s+(.*)$/i);
  if (specMatch) {
    const query = specMatch[1].toLowerCase().trim();
    const targets = [
      { name: "full", desc: "Complete master security field guide & doctrine" },
      { name: "doors", desc: "Attack surface catalog: auth bypass, tokens, BOLA, injection" },
      { name: "behavior", desc: "Operational mindset, reluctance protocol, two hard gates" },
      { name: "contract", desc: "Scope boundary laws, host data immunity, limits" },
      { name: "doctrine", desc: "6-phase campaign loop: Map -> Hypothesize -> Probe -> Control" },
      { name: "evidence", desc: "Finding lifecycles (candidate -> confirmed), negative controls" },
      { name: "exfil", desc: "Data extraction procedures across SQL, NoSQL, Cache, IMDS" },
      { name: "secrets", desc: "Real-time verbatim disclosure, 0600 operator loot vault" },
      { name: "backdoor", desc: "Undocumented access paths, quiet profiling, preservation" },
      { name: "status", desc: "Phase checkpoints, coverage denominators, blocker reports" },
      { name: "web/map", desc: "Layer 1: Surface discovery, TLS SANs, CDN headers, routes" },
      { name: "web/express", desc: "Layer 2: Node.js/Express prototype pollution, Mongoose injection" },
      { name: "web/django-flask", desc: "Layer 2: Python Jinja2 SSTI, pickle/yaml, SECRET_KEY forgery" },
      { name: "web/spring", desc: "Layer 2: Java Spring unauth actuators, SpEL injection, Jackson" },
      { name: "auth/jwt", desc: "Layer 3: JWT alg none, RS->HS confusion, kid traversal, jku/x5u" },
      { name: "auth/oauth-sso", desc: "Layer 3: OAuth redirect_uri, PKCE downgrade, SAML XSW" },
      { name: "vulns/sqli", desc: "Layer 3: UNION, boolean-blind, time-blind injection with controls" },
      { name: "vulns/ssrf", desc: "Layer 3: Cloud IMDS harvesting, loopback encodings, DNS rebinding" },
      { name: "vulns/idor", desc: "Layer 3: BOLA/BFLA cross-tenant substitution with baseline controls" },
      { name: "network/surface", desc: "Network: Port sweeps, banner grabbing, daemon discovery" },
      { name: "system/privesc", desc: "System: SUID/SGID binaries, GTFOBins, sudo rules, cron scripts" },
      { name: "cloud/infra", desc: "Cloud: AWS IMDSv1/v2, GCP metadata, S3 bucket ACLs, K8s tokens" },
    ];

    const baseCmd = beforeCursor.split(/\s+/)[0];
    return targets
      .filter((t) => !query || t.name.toLowerCase().includes(query) || t.desc.toLowerCase().includes(query))
      .map((t) => ({
        id: `subcommand-spec-${t.name}`,
        label: `${baseCmd} ${t.name}`,
        detail: t.desc,
        insertText: `${baseCmd} ${t.name}`,
        category: "subcommand" as const,
        replaceRange: { start: 0, end: input.length },
      }));
  }

  /* 5. Top-level slash commands */
  const query = beforeCursor.toLowerCase();
  const suggestions: SuggestionItem[] = [];

  for (const cmd of BUILTIN_COMMANDS) {
    const matchesPrimary = cmd.name.toLowerCase().startsWith(query);
    const matchesAlias = cmd.aliases?.some((a) => a.toLowerCase().startsWith(query));

    if (matchesPrimary || matchesAlias) {
      suggestions.push({
        id: `command-${cmd.name}`,
        label: cmd.name + (cmd.hasArgs ? " [args]" : ""),
        detail: cmd.description,
        insertText: cmd.name + (cmd.hasArgs ? " " : ""),
        category: "command",
        replaceRange: { start: 0, end: beforeCursor.length },
      });
    }
  }

  /* Fallback: if user made a typo (e.g. /sessiions), find closest command via fuzzy similarity */
  if (suggestions.length === 0 && query.length >= 3) {
    const matchesFuzzy = BUILTIN_COMMANDS.filter((cmd) => {
      const sim = similarity(cmd.name.toLowerCase(), query);
      return sim >= 0.55 || cmd.name.toLowerCase().includes(query.slice(1, 4));
    });

    for (const cmd of matchesFuzzy) {
      suggestions.push({
        id: `command-fuzzy-${cmd.name}`,
        label: cmd.name + (cmd.hasArgs ? " [args]" : ""),
        detail: cmd.description,
        insertText: cmd.name + (cmd.hasArgs ? " " : ""),
        category: "command",
        replaceRange: { start: 0, end: beforeCursor.length },
      });
    }
  }

  return suggestions;
}
