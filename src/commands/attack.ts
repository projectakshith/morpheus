import path from "node:path";
import fs from "node:fs/promises";
import type { CommandHandler, CommandContext } from "./types";
import type { Thread } from "../core/thread";
import {
  createEngagement,
  engagementPath,
  loadEngagement,
  saveEngagement,
} from "../core/engagement";
import {
  activateSecuritySession,
  beginSecuritySession,
  deactivateSecuritySession,
  getSecuritySession,
  setSecuritySession,
} from "../core/securitySession";
import { loadSecurityState } from "../core/securityState";
import { buildSecurityReport, dedupeFindings, isConfirmedReportStatus, type LedgerSnapshot } from "../security/report";
import { SQLiteEvidenceStore, defaultEvidenceDbPath } from "../security/evidence/db";
import { ensureEngagementWorkspace } from "../core/workspace";
import { readPlaybook, chapters, domains } from "../security/playbooks/index";
import { loadSecuritySnapshot } from "../security/campaign/snapshot";
import { formatAttackPlan, formatCheckpointsView } from "../security/campaign/plan";
import { formatError } from "../utils/errors";

const USAGE = [
  "usage: `/attack <host|url> [--auth <reference>] [--methods GET,HEAD] [--rps 5] [--days 30] [--allow-private] [--model <id>]`",
  "       `/attack status` — display active session scope",
  "       `/attack resume` — resume an existing saved engagement from disk for this session",
  "       `/attack reset`  — clear saved engagement scope from workspace",
  "       `/attack loot`   — view captured unredacted credentials and sensitive tokens",
  "       `/attack report` — generate structured executive report with findings",
  "       `/attack plan`   — show the stage checklist, gate, blockers and tools",
  "       `/attack checkpoints` — show the campaign checkpoint timeline",
  "",
  "Only name hosts you own or are authorized to test. The scope is written to `.morpheus/engagement.json` and every recon call checks it.",
].join("\n");

function addThread(ctx: CommandContext, response: string): void {
  const thread: Thread = {
    id: `thread_${Date.now()}`,
    index: ctx.threadsCount + 1,
    prompt: ctx.taskText,
    response,
    isStreaming: false,
    steps: [],
    isExpanded: false,
    status: "completed",
    stepCount: 0,
    startTime: Date.now(),
    durationMs: 0,
  };
  ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
  ctx.setThreads((prev) => [...prev, thread]);
}

interface AttackArgs {
  target: string;
  subcommand: "status" | "loot" | "report" | "probe" | "drill" | "resume" | "reset" | "plan" | "checkpoints" | "none";
  goal?: string;
  depth?: string;
  auth: string;
  methods: string[];
  effects: string[];
  hosts: string[];
  scopeFile: string;
  autonomy: "standard" | "unrestricted";
  rps: number;
  days: number;
  allowPrivate: boolean;
  model: string;
}

/**
 * Read a downloaded program scope (HackerOne / Bugcrowd / plain list) and pull
 * the hostnames out of it. Wildcards are preserved. Nothing here decides
 * authorization — the operator downloaded the program file; this only saves
 * them from retyping 40 hosts and from silently missing one.
 */
export async function readScopeFile(filePath: string): Promise<{ hosts: string[]; entries: number }> {
  const raw = await fs.readFile(filePath, "utf8");
  const text = raw.trim();
  const found = new Set<string>();
  const consider = (value: string) => {
    const candidate = value.trim().replace(/^[*.]*/, (prefix) => (prefix.includes("*") ? "*." : ""));
    const normalized = candidate.replace(/[),;"'<>\]]+$/, "");
    const wildcard = normalized.startsWith("*.");
    const bare = wildcard ? normalized.slice(2) : normalized;
    let host = "";
    try {
      host = new URL(bare.includes("://") ? bare : `https://${bare}`).hostname.toLowerCase();
    } catch {
      return;
    }
    if (!/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return;
    found.add(wildcard ? `*.${host}` : host);
  };

  if (text.startsWith("{") || text.startsWith("[")) {
    const stack: unknown[] = [JSON.parse(text)];
    while (stack.length) {
      const value = stack.pop();
      if (typeof value === "string") consider(value);
      else if (Array.isArray(value)) stack.push(...value);
      else if (value && typeof value === "object") stack.push(...Object.values(value as Record<string, unknown>));
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || /^#/.test(line.trim())) continue;
      const token = line.split(/[\s,;]+/).find((part) => /\./.test(part) && !/^[a-z]+:/i.test(part));
      if (token) consider(token);
    }
  }
  return { hosts: [...found].sort(), entries: found.size };
}

function parseArgs(tokens: string[]): AttackArgs {
  const parsed: AttackArgs = {
    target: "",
    subcommand: "none",
    auth: "",
    methods: [],
    effects: [],
    hosts: [],
    scopeFile: "",
    autonomy: "unrestricted",
    rps: 10,
    days: 30,
    allowPrivate: false,
    model: "",
  };

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "status") {
      parsed.subcommand = "status";
    } else if (token === "loot" || token === "secrets" || token === "vault") {
      parsed.subcommand = "loot";
    } else if (token === "report" || token === "summary") {
      parsed.subcommand = "report";
    } else if (token === "plan") {
      parsed.subcommand = "plan";
    } else if (token === "checkpoints" || token === "timeline") {
      parsed.subcommand = "checkpoints";
    } else if (token === "probe") {
      parsed.subcommand = "probe";
    } else if (token === "drill") {
      parsed.subcommand = "drill";
    } else if (token === "resume" || token === "rearm") {
      parsed.subcommand = "resume";
    } else if (token === "reset" || token === "clear") {
      parsed.subcommand = "reset";
    } else if (token === "--goal") {
      parsed.goal = tokens[++index] ?? "";
    } else if (token === "--depth") {
      parsed.depth = tokens[++index] ?? "";
    } else if (token === "--auth" || token === "--authorized-by") {
      parsed.auth = tokens[++index] ?? "";
    } else if (token === "--methods") {
      parsed.methods = (tokens[++index] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    } else if (token === "--effects") {
      parsed.effects = (tokens[++index] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    } else if (token === "--hosts") {
      parsed.hosts = (tokens[++index] ?? "").split(",").map((value) => value.trim()).filter(Boolean);
    } else if (token === "--scope-file") {
      parsed.scopeFile = tokens[++index] ?? "";
    } else if (token === "--standard") {
      parsed.autonomy = "standard";
    } else if (token === "--rps") {
      parsed.rps = Number(tokens[++index]);
    } else if (token === "--days") {
      parsed.days = Number(tokens[++index]);
    } else if (token === "--allow-private") {
      parsed.allowPrivate = true;
    } else if (token === "--model") {
      parsed.model = tokens[++index] ?? "";
    } else if (!parsed.target && !token.startsWith("-")) {
      parsed.target = token;
    }
  }
  return parsed;
}

export class AttackCommand implements CommandHandler {
  public readonly name = "attack";
  public readonly description = "Declare an authorized engagement and switch to the attack view";
  public readonly aliases = ["/attack", "/engage"];

  public matches(trimmed: string): boolean {
    return /^\/(?:attack|engage)(?:\s|$)/i.test(trimmed);
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const cwd = ctx.cwd ?? process.cwd();
    const args = parseArgs(trimmed.trim().split(/\s+/).slice(1));
    const before = getSecuritySession();
    const previousModel = before.active ? before.previousModel : ctx.currentModel;
    if (!before.active) setSecuritySession({ previousModel });
    if (args.model) {
      ctx.setCurrentModel(args.model);
      setSecuritySession({ model: args.model, previousModel });
    }

    if (args.subcommand === "loot") {
      const lootDir = path.join(cwd, ".morpheus", "loot", "credentials");
      try {
        const files = await fs.readdir(lootDir);
        if (files.length === 0) {
          addThread(ctx, "### Captured Loot & Operator Vault\nNo credentials or tokens captured yet.");
          return true;
        }
        const entries: string[] = [];
        for (const file of files) {
          const content = await fs.readFile(path.join(lootDir, file), "utf8");
          entries.push(`#### ${file}\n\`\`\`\n${content.trim()}\n\`\`\``);
        }
        addThread(ctx, `### Captured Loot & Operator Vault (${files.length} records)\n\n${entries.join("\n\n")}`);
      } catch {
        addThread(ctx, "### Captured Loot & Operator Vault\nNo credentials or tokens recorded in `.morpheus/loot/credentials/`.");
      }
      return true;
    }

    if (args.subcommand === "report") {
      const engagement = await loadEngagement(cwd);
      if (!engagement) {
        addThread(ctx, "No active engagement. Run `/attack <host>` first to declare scope.");
        return true;
      }
      const state = await loadSecurityState(engagement.id, cwd);
      // Durable ledger snapshot, when an evidence database already exists for
      // this workspace. Reporting never creates one just to read it.
      let ledger: LedgerSnapshot | undefined;
      const dbPath = defaultEvidenceDbPath(cwd);
      try {
        await fs.access(dbPath);
        const store = new SQLiteEvidenceStore(dbPath);
        store.initSync();
        try {
          ledger = {
            facts: store.listFacts(engagement.id, 200),
            coverage: store.listCoverage(engagement.id),
            intents: store.listIntents(engagement.id),
          };
        } finally {
          store.close();
        }
      } catch {
        ledger = undefined;
      }
      const generatedAt = new Date();
      const report = buildSecurityReport(state, generatedAt, ledger ? { ledger } : {});
      const header = [
        `# Security Assessment Report: ${engagement.target}`,
        `**Authorization:** ${engagement.authorizedBy} | **Generated:** ${generatedAt.toISOString()}`,
        `**Allowed Scope:** ${engagement.allowedHosts.join(", ")} (${engagement.allowedMethods.join(", ")})`,
        "",
      ].join("\n");
      const markdownDoc = `${header}\n${report.markdown}`;
      const workspace = await ensureEngagementWorkspace(engagement);
      const reportPath = path.join(workspace.dir, "report.md");
      const sarifPath = path.join(workspace.dir, "report.sarif");
      const jsonPath = path.join(workspace.dir, "report.json");
      await fs.writeFile(reportPath, markdownDoc, { encoding: "utf8", mode: 0o600 });
      await fs.writeFile(sarifPath, report.sarif, { encoding: "utf8", mode: 0o600 });
      await fs.writeFile(jsonPath, report.json, { encoding: "utf8", mode: 0o600 });
      /* One document per finding, written as it is confirmed, in the folder the
       * operator actually triages from. Only deduplicated winners get a doc:
       * confirmed-family in vulns/confirmed/, candidates in vulns/potential/. */
      const { unique } = dedupeFindings(state.findings);
      const written: string[] = [];
      for (const finding of unique) {
        const folder = isConfirmedReportStatus(finding.status)
          ? "confirmed"
          : finding.status === "candidate" || finding.status === "needs-validation"
            ? "potential"
            : null;
        const slug = finding.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "finding";
        const file = folder ? path.join(workspace.dir, "vulns", folder, `${finding.id}-${slug}.md`) : null;
        // Promotion/demotion cleanup: a finding that moved between
        // potential/ and confirmed/ (or stopped qualifying) must not leave
        // its previous document behind alongside the new one.
        for (const dirName of ["confirmed", "potential"]) {
          const dir = path.join(workspace.dir, "vulns", dirName);
          const entries = await fs.readdir(dir).catch(() => [] as string[]);
          for (const entry of entries) {
            if (!entry.startsWith(`${finding.id}-`)) continue;
            const candidate = path.join(dir, entry);
            if (candidate !== file) await fs.rm(candidate, { force: true });
          }
        }
        if (!folder || !file) continue;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, [
          `# ${finding.title}`,
          "",
          `- **Severity:** ${finding.severity ?? "unknown"}`,
          `- **State:** ${finding.status}`,
          `- **Finding id:** ${finding.id}`,
          `- **Engagement:** ${engagement.id} · ${engagement.target}`,
          `- **Recorded:** ${generatedAt.toISOString()}`,
          "",
          "## Rationale",
          finding.rationale || "not recorded",
          "",
          "## Evidence",
          ...(finding.evidenceRefs.length ? finding.evidenceRefs.map((ref) => `- ${ref}`) : ["- none recorded"]),
          "",
          "## Scope under which this was observed",
          `- hosts: ${engagement.allowedHosts.join(", ")}`,
          `- methods: ${engagement.allowedMethods.join(", ")}`,
          `- effects: ${engagement.permittedEffects.join(", ")}`,
          "",
        ].join("\n"), { encoding: "utf8", mode: 0o600 });
        written.push(file);
      }
      addThread(ctx, [
        markdownDoc,
        "",
        `Report written: ${reportPath}`,
        `SARIF written: ${sarifPath}`,
        `JSON written: ${jsonPath}`,
        ...(written.length ? [`Finding documents (${written.length}):`, ...written.map((file) => `- ${file}`)] : []),
      ].join("\n"));
      return true;
    }

    if (args.subcommand === "plan" || args.subcommand === "checkpoints") {
      const engagement = await loadEngagement(cwd);
      if (!engagement) {
        addThread(ctx, "No active engagement. Run `/attack <host>` first to declare scope.");
        return true;
      }
      const snapshot = await loadSecuritySnapshot(cwd, { engagementId: engagement.id });
      if (!snapshot) {
        addThread(ctx, "No campaign state found for this workspace engagement yet.");
        return true;
      }
      addThread(ctx, args.subcommand === "plan" ? formatAttackPlan(snapshot) : formatCheckpointsView(snapshot));
      return true;
    }

    if (args.subcommand === "probe") {
      const engagement = await loadEngagement(cwd);
      if (!engagement) {
        addThread(ctx, "No active engagement. Run `/attack <host>` first to declare scope.");
        return true;
      }
      activateSecuritySession(engagement);
      const objective = `Probe ${engagement.target} following the Layer 1 web map, record the attributed asset inventory, and continue autonomously through the next highest-value in-scope checks.`;
      addThread(
        ctx,
        [
          `### Autonomous Probe Workflow Initiated: **${engagement.target}**`,
          `**Scope:** ${engagement.allowedHosts.join(", ")} | **Methods:** ${engagement.allowedMethods.join(", ")}`,
          `**Workflow Plan:**`,
          `1. Execute Layer 1 reconnaissance mapping using \`field_guide("web/map")\` and \`security_recon\`.`,
          `2. Inspect open ports, TLS certificates, reverse-proxy headers, and route catalogs.`,
          `3. Parallelize surface discovery via Matrix worker \`merovingian\` and protocol analysis via \`keymaker\`.`,
          `4. Record attributed findings and candidates into \`security_state\`.`,
          "",
          "Execution started; the objective remains active across follow-up turns.",
        ].join("\n")
      );
      ctx.setTaskObjective?.(objective, [
        "Execute Layer 1 reconnaissance mapping",
        "Continue with the next highest-value in-scope check",
      ]);
      ctx.startTurn?.(objective);
      return true;
    }

    if (args.subcommand === "drill") {
      const engagement = await loadEngagement(cwd);
      if (!engagement) {
        addThread(ctx, "No active engagement. Run `/attack <host>` first to declare scope.");
        return true;
      }
      activateSecuritySession(engagement);
      const goal = args.goal || "Demonstrate verified access or objective completion with controls";
      const objective = `Drill ${engagement.target} toward goal '${goal}' with falsifiable hypotheses and negative controls, continuing autonomously until the goal is demonstrated or an explicit blocker is recorded.`;
      addThread(
        ctx,
        [
          `### Autonomous Drill Workflow Initiated: **${engagement.target}**`,
          `**Goal:** ${goal}`,
          `**Scope:** ${engagement.allowedHosts.join(", ")}`,
          `**Workflow Plan:**`,
          `1. Formulate falsifiable attack hypothesis using Matrix worker \`oracle\`.`,
          `2. Schedule primary probe alongside mandatory negative control to eliminate reflection/caching artifacts.`,
          `3. Audit candidate findings using Matrix worker \`smith\` before confirming.`,
          `4. Persist verbatim evidence and update \`security_state\` ledger.`,
          "",
          "Execution started; the goal remains active across follow-up turns.",
        ].join("\n")
      );
      ctx.setTaskObjective?.(objective, [
        "Formulate a falsifiable attack hypothesis",
        "Run the primary probe with a negative control",
      ]);
      ctx.startTurn?.(objective);
      return true;
    }

    if (args.subcommand === "reset") {
      deactivateSecuritySession();
      try {
        await fs.unlink(engagementPath(cwd));
        addThread(ctx, "Cleared saved engagement scope from `.morpheus/engagement.json`. This workspace is now fresh.");
      } catch {
        addThread(ctx, "No saved engagement scope found on disk to reset.");
      }
      return true;
    }

    if (args.subcommand === "resume") {
      const engagement = await loadEngagement(cwd);
      if (!engagement) {
        addThread(ctx, "No saved engagement found on disk. Run `/attack <host>` to declare a new scope.");
        return true;
      }
      if (new Date(engagement.expiresAt).getTime() <= Date.now()) {
        beginSecuritySession();
        addThread(
          ctx,
          `Saved scope for **${engagement.target}** expired on ${engagement.expiresAt.slice(0, 10)}. Re-arm with \`/attack <host>\`.\n\n${USAGE}`
        );
        return true;
      }
      activateSecuritySession(engagement);
      addThread(
        ctx,
        [
          `Resumed saved engagement for this session: **${engagement.target}**`,
          `Authorized by: ${engagement.authorizedBy}`,
          `Allowed hosts: ${engagement.allowedHosts.join(", ")}`,
          ...(engagement.allowedOrigins?.length ? [`Allowed origins: ${engagement.allowedOrigins.join(", ")}`] : []),
          `Methods: ${engagement.allowedMethods.join(", ")} · ${engagement.maxRequestsPerSecond} rps`,
          `Expires: ${engagement.expiresAt.slice(0, 10)}`,
        ].join("\n")
      );
      return true;
    }

    if (args.subcommand === "status") {
      const activeSession = getSecuritySession();
      const engagementOnDisk = await loadEngagement(cwd);

      // If this session has not armed an engagement yet, do NOT auto-activate a past session's file!
      if (!activeSession.engagementId) {
        beginSecuritySession();
        if (engagementOnDisk && new Date(engagementOnDisk.expiresAt).getTime() <= Date.now()) {
          addThread(
            ctx,
            `saved scope for **${engagementOnDisk.target}** expired on ${engagementOnDisk.expiresAt.slice(0, 10)}. Attack mode remains active without network scope; re-arm with \`/attack <host>\`.\n\n${USAGE}`
          );
        } else if (engagementOnDisk) {
          addThread(
            ctx,
            [
              "attack mode active, but no network scope is armed for this active session.",
              `Found saved workspace engagement on disk for **${engagementOnDisk.target}** (authorized by ${engagementOnDisk.authorizedBy}, expires ${engagementOnDisk.expiresAt.slice(0, 10)}).`,
              "Run `/attack resume` to arm that target for this session, or `/attack <host>` to declare a new target.",
            ].join("\n")
          );
        } else {
          addThread(
            ctx,
            `attack mode active, but no scope is published. Name a target in chat or run \`/attack <host>\` to declare the scope.`
          );
        }
        return true;
      }

      // If active session has an engagementId, load and show it
      const engagement = engagementOnDisk && engagementOnDisk.id === activeSession.engagementId
        ? engagementOnDisk
        : await loadEngagement(cwd);

      if (!engagement) {
        beginSecuritySession();
        addThread(
          ctx,
          `attack mode active, but no scope is published. Name a target and state your authorization in chat, or run \`/attack <host>\` to declare the scope.`
        );
        return true;
      }
      if (new Date(engagement.expiresAt).getTime() <= Date.now()) {
        beginSecuritySession();
        addThread(
          ctx,
          `saved scope for **${engagement.target}** expired on ${engagement.expiresAt.slice(0, 10)}. Attack mode remains active without network scope; re-arm with \`/attack <host>\`.\n\n${USAGE}`
        );
        return true;
      }
      addThread(
        ctx,
        [
          `active scope: **${engagement.target}**`,
          `authorized by: ${engagement.authorizedBy}`,
          `hosts: ${engagement.allowedHosts.join(", ")}`,
          ...(engagement.allowedOrigins?.length ? [`origins: ${engagement.allowedOrigins.join(", ")}`] : []),
          `methods: ${engagement.allowedMethods.join(", ")} · ${engagement.maxRequestsPerSecond} rps`,
          `private targets: ${engagement.allowPrivateTargets ? "allowed" : "blocked"}`,
          ...(getSecuritySession().model ? [`model route: ${getSecuritySession().model}`] : []),
          `expires: ${engagement.expiresAt.slice(0, 10)}`,
          `file: ${path.relative(cwd, engagementPath(cwd))}`,
        ].join("\n")
      );
      return true;
    }

    if (!args.target) {
      beginSecuritySession();
      addThread(
        ctx,
        `attack mode active. No scope yet, so network actions stay blocked.\n\n${USAGE}`
      );
      return true;
    }

    try {
      let scopeFileHosts: string[] = [];
      let scopeFileNote = "";
      if (args.scopeFile) {
        const resolved = path.resolve(cwd, args.scopeFile);
        const parsed = await readScopeFile(resolved);
        scopeFileHosts = parsed.hosts;
        scopeFileNote = `\nprogram scope: ${path.basename(resolved)} → ${parsed.entries} host(s)`;
      }
      const engagement = createEngagement({
        target: args.target,
        authorizedBy: args.auth || "operator-declared via /attack",
        autonomy: args.autonomy,
        ...(args.methods.length ? { allowedMethods: args.methods } : {}),
        ...(args.effects.length ? { permittedEffects: args.effects } : {}),
        ...(args.hosts.length || scopeFileHosts.length
          ? { allowedHosts: [args.target, ...args.hosts, ...scopeFileHosts] }
          : {}),
        maxRequestsPerSecond: args.rps,
        allowPrivateTargets: args.allowPrivate,
        days: args.days,
      });
      await saveEngagement(engagement, cwd);
      activateSecuritySession(engagement);
      const workspace = await ensureEngagementWorkspace(engagement);
      const objective = `Assess ${engagement.target}, map the in-scope attack surface, record evidence-backed candidates and negative results, and continue autonomously through the next highest-value read-only checks until the objective is demonstrated or an explicit blocker is recorded.`;
      addThread(
        ctx,
        [
          `attack mode armed for **${engagement.target}**`,
          `authorized by: ${engagement.authorizedBy}`,
          `autonomy: **${engagement.autonomy}** · effects: ${engagement.permittedEffects.join(", ")}`,
          `methods: ${engagement.allowedMethods.join(", ")} · ${engagement.maxRequestsPerSecond} rps`,
          `private targets: ${engagement.allowPrivateTargets ? "allowed" : "blocked"}`,
          ...(getSecuritySession().model ? [`model route: ${getSecuritySession().model}`] : []),
          `expires: ${engagement.expiresAt.slice(0, 10)}`,
          `scope file: ${path.relative(cwd, engagementPath(cwd))}`,
          `workspace: \`${workspace.dir}\`${workspace.created ? " (created)" : " (reused)"}${scopeFileNote}`,
          "",
          "The coordinator loads `security-engagement`. Recon runs through `security_recon`; raw responses stay in the evidence folder.",
          "Assessment started; the objective remains active across follow-up turns.",
        ].join("\n")
      );
      ctx.setTaskObjective?.(objective, [
        "Map the in-scope attack surface",
        "Continue with the next highest-value read-only check",
      ]);
      ctx.startTurn?.(objective);
    } catch (error) {
      addThread(ctx, `Could not arm the engagement: ${formatError(error)}\n\n${USAGE}`);
    }
    return true;
  }
}

export class NormalCommand implements CommandHandler {
  public readonly name = "normal";
  public readonly description = "Leave attack view and return to coding mode";
  public readonly aliases = ["/normal", "/coding"];

  public matches(trimmed: string): boolean {
    return /^\/(?:normal|coding)(?:\s|$)/i.test(trimmed);
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const cwd = ctx.cwd ?? process.cwd();
    const state = getSecuritySession();
    if (state.model && state.previousModel && ctx.currentModel === state.model) {
      ctx.setCurrentModel(state.previousModel);
    }
    deactivateSecuritySession();
    addThread(
      ctx,
      `returned to coding mode. The engagement scope is still at \`${path.relative(cwd, engagementPath(cwd))}\` for the audit trail.`
    );
    return true;
  }
}

export class OffenseSpecCommand implements CommandHandler {
  public readonly name = "offensespec";
  public readonly description = "Load the offense specification or focused playbooks into view: /offensespec [full|<chapter>|<domain>]";
  public readonly aliases = ["/offensespec", "/spec", "/playbook"];

  public matches(trimmed: string): boolean {
    return /^\/(?:offensespec|spec|playbook)(?:\s|$)/i.test(trimmed);
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const tokens = trimmed.trim().split(/\s+/).slice(1);
    const requested = (tokens[0] || "full").toLowerCase();

    try {
      const content = await readPlaybook(requested);

      // 1. Inject into the agent's active context and session state
      setSecuritySession({ activeSpec: requested });
      const specSystemMessage = `<offense-specification target="${requested}">\n${content}\n</offense-specification>`;
      ctx.setHistory?.((prev) => [...prev, { role: "system", content: specSystemMessage }]);

      // 2. If an agent turn is actively running, steer it directly
      if (ctx.isAgentRunning && ctx.steer) {
        ctx.steer(`Loaded offense specification '${requested}'. Follow these directives strictly.`);
      }

      // 3. Compact UI card in the chat thread with expandable content
      const thread: Thread = {
        id: `thread_${Date.now()}`,
        index: ctx.threadsCount + 1,
        prompt: ctx.taskText,
        response: `⚡ **Offense Specification Loaded: \`${requested}\`** (${content.length.toLocaleString()} characters)\nInjected into agent context and displayed in Security HUD on the right. Expand the step below to inspect full markdown.`,
        isStreaming: false,
        steps: [
          {
            id: `step_spec_${Date.now()}`,
            type: "note",
            name: "offense_specification",
            args: { target: requested, characters: content.length },
            outputSummary: `Specification document: ${requested} (${content.length.toLocaleString()} chars)`,
            output: content,
            isOutputExpanded: false,
          },
        ],
        isExpanded: false,
        status: "completed",
        stepCount: 1,
        startTime: Date.now(),
        durationMs: 0,
      };
      ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [...prev, thread]);
    } catch (error) {
      addThread(
        ctx,
        `Error loading specification: ${formatError(error)}\n\n` +
        `**Available targets:**\n` +
        `- \`full\` (Complete master field guide)\n` +
        `- Core chapters: ${chapters.map((c: string) => `\`${c}\``).join(", ")}\n` +
        `- Domain guides: ${domains.map((d: string) => `\`${d}\``).join(", ")}`
      );
    }
    return true;
  }
}

export class CheckpointsCommand implements CommandHandler {
  public readonly name = "checkpoints";
  public readonly description = "Show the campaign checkpoint timeline for the armed engagement";
  public readonly aliases = ["/checkpoints", "/timeline"];

  public matches(trimmed: string): boolean {
    return /^\/(?:checkpoints|timeline)(?:\s|$)/i.test(trimmed);
  }

  public async execute(_trimmed: string, ctx: CommandContext): Promise<boolean> {
    return attackCommand.execute("/attack checkpoints", ctx);
  }
}

export const attackCommand = new AttackCommand();
export const normalCommand = new NormalCommand();
export const offenseSpecCommand = new OffenseSpecCommand();
export const checkpointsCommand = new CheckpointsCommand();
