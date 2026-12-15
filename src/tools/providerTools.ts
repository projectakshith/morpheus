import type { ToolDefinition, ToolParameterSchema } from "../core/types";
import { createHash } from "node:crypto";
import {
  executeReconCapability,
  type ReconExecution,
  type ReconExecutionDeps,
} from "../security/runtime/reconExecutor";
import { registeredDrivers, type RegisteredDriver } from "../security/providers/registry";
import { loadEngagement } from "../core/engagement";
import { SQLiteEvidenceStore, defaultEvidenceDbPath } from "../security/evidence/db";
import { redactSecrets } from "../security/redactSecrets";
import {
  availablePackageManagers,
  checkToolVersion,
  detectHost,
  planInstall,
  resolveTool,
  type ResolvedTool,
  type ToolRequirement,
} from "../security/providers/toolRegistry";

/**
 * Model-facing provider tools.
 *
 * One tool per capability, a closed schema, no raw provider flags. Provider
 * selection, authorization, budgets, artifact persistence and coverage all stay
 * inside the runtime, so a model cannot reach a binary without passing the gate.
 */

interface ClosedSchema extends ToolParameterSchema {
  additionalProperties: false;
  properties: Record<string, ToolParameterSchema>;
}

function closeSchema(schema: ToolParameterSchema): ClosedSchema {
  return {
    type: "object",
    additionalProperties: false,
    properties: schema.properties ?? {},
    ...(schema.required ? { required: schema.required } : {}),
    ...(schema.minProperties !== undefined ? { minProperties: schema.minProperties } : {}),
    ...(schema.maxProperties !== undefined ? { maxProperties: schema.maxProperties } : {}),
  } as ClosedSchema;
}

function slug(capability: string): string {
  return capability.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "");
}

/** Stable model-facing tool name for a capability. */
export function providerToolName(entry: RegisteredDriver): string {
  return slug(entry.driver.capability);
}

function render(execution: ReconExecution): string {
  const lines: string[] = [
    `status: ${execution.status}`,
    `capability: ${execution.capability} · provider: ${execution.provider.id}${execution.provider.version ? ` ${execution.provider.version}` : ""}`,
    `summary: ${execution.summary}`,
  ];
  if (execution.diagnostics.length) {
    lines.push("diagnostics:");
    for (const item of execution.diagnostics) {
      lines.push(`  - ${item.code}: ${item.message}${item.correction ? ` | fix: ${item.correction}` : ""}`);
    }
  }
  if (execution.installPlan) {
    const plan = execution.installPlan;
    lines.push("install plan (operator approval required before execution):");
    if (plan.argv) lines.push(`  command: ${plan.argv.join(" ")}`);
    if (plan.manualInstructions) lines.push(`  manual: ${plan.manualInstructions}`);
    if (plan.requiresElevation) lines.push("  requires elevation: yes");
    lines.push(`  verify: ${plan.verify ? `${plan.verify.executable} ${plan.verify.versionArgs.join(" ")}` : "none"}`);
  }
  const coverage = execution.coverage;
  lines.push(
    `coverage: completed ${coverage.completed.length}/${coverage.intended.length} · unresolved ${coverage.unresolved.length} · skipped ${coverage.skipped.length}`,
  );
  if (coverage.unresolved.length) lines.push(`unresolved: ${coverage.unresolved.slice(0, 20).join(", ")}`);
  if (coverage.skipped.length) lines.push(`skipped: ${coverage.skipped.slice(0, 20).join(", ")}`);
  if (coverage.blindSpots.length) lines.push(`blind spots: ${coverage.blindSpots.join("; ")}`);

  if (execution.observations.length) {
    lines.push(`observations (${execution.observations.length}):`);
    for (const item of execution.observations.slice(0, 80)) {
      lines.push(`  - [${item.confidence}] ${item.kind} ${item.target} ${JSON.stringify(item.attributes)}`);
    }
    if (execution.observations.length > 80) {
      lines.push(`  … ${execution.observations.length - 80} more in the evidence artifact`);
    }
  }
  for (const artifact of execution.artifacts) {
    lines.push(`artifact ${artifact.kind}: ${artifact.path} sha256=${artifact.sha256} bytes=${artifact.sizeBytes}`);
  }
  if (execution.evidencePath) lines.push(`evidence: ${execution.evidencePath}`);
  lines.push(
    `budget: requests ${execution.budget.actual.requests}/${execution.budget.reserved.requests} · time ${execution.budget.actual.durationMs}/${execution.budget.reserved.durationMs}ms · data ${execution.budget.actual.dataBytes}B`,
  );
  if (execution.suggestedNextActions.length) {
    lines.push("next actions:");
    for (const action of execution.suggestedNextActions) {
      lines.push(`  - ${action.capability}: ${action.rationale} · args ${JSON.stringify(action.arguments)}`);
    }
  }
  return lines.join("\n");
}

function toolStatus(execution: ReconExecution): "success" | "partial" | "timed_out" | "cancelled" | "invalid_arguments" | "error" {
  switch (execution.status) {
    case "success":
    case "empty":
      return "success";
    case "partial":
      return "partial";
    case "timed_out":
      return "timed_out";
    case "cancelled":
      return "cancelled";
    case "blocked":
      return "invalid_arguments";
    default:
      return "error";
  }
}

const DESCRIPTIONS: Record<string, string> = {
  "subdomains.passive":
    "Passively enumerate subdomains from public sources. Sends no packets to the target. Results are candidates that still require DNS or HTTP verification. Discovered hosts outside the engagement scope are recorded as skipped, never probed.",
  "dns.resolve":
    "Resolve A/AAAA/CNAME/MX/NS/TXT/SOA/CAA/SRV records for in-scope names. Run before any HTTP probe so dead hosts do not consume budget. Unresolved names are reported explicitly.",
  "http.probe":
    "Probe in-scope hosts for live HTTP(S) services: status, title, server, technology, TLS subject/issuer/SAN, redirects. Use on hosts already verified to resolve.",
  "web.crawl":
    "Crawl one live web target and enumerate reachable routes, forms and JavaScript-extracted endpoints.",
  "network.ports":
    "Discover open TCP ports on in-scope hosts. Open ports are observations, not identified services; identify the protocol afterwards.",
  "web.content-discovery":
    "Fuzz paths under a base URL using an operator-supplied wordlist filename. Paths and shell fragments are rejected.",
  "vulnerabilities.scan":
    "Run bounded nuclei templates against in-scope targets. Every match is a lead that requires independent effect-specific verification before it becomes a finding.",
  "internet.assets":
    "Query third-party asset search engines. Results are candidate assets, never in-scope by default, and are never probed automatically.",
  "android.inventory":
    "Read an APK/AAB package identity from its manifest: package name, version, SDK levels, permissions, declared components, native ABIs, debug flag. Analysis is local and read-only.",
  "android.manifest":
    "Decode the compiled AndroidManifest: application security flags, every component with its exported state, intent filters, deep links and authorities. Exported components without a permission are surfaced as derived leads.",
  "android.signing":
    "Verify APK signing: which signature schemes verify, every signer certificate with digests and key algorithm, and whether the package is signed with the public Android debug key.",
};

function describe(entry: RegisteredDriver): string {
  const capability = entry.driver.capability;
  const base = DESCRIPTIONS[capability] ?? entry.driver.displayName;
  const local = entry.driver.localArtifact
    ? "This provider reads a local artifact inside the engagement workspace; it sends no network traffic."
    : `Effects: ${entry.driver.effects.join(", ")}.`;
  return `${base} ${local} Runs through the engagement authorization gate, writes raw stdout/stderr artifacts with SHA-256, salvages complete records from malformed or truncated output, and reports exact coverage.`;
}

export interface ProviderToolOptions {
  deps?: ReconExecutionDeps;
  cwd?: string;
  /**
   * Tool names already registered in this mode. A provider whose natural name
   * collides is exposed as `provider_<name>` so the existing tool is never
   * silently shadowed — a shadowed tool is a behaviour change nobody asked for.
   */
  reservedNames?: ReadonlySet<string>;
  /**
   * Optional readiness map from a prior discovery pass. When supplied, tools
   * for unavailable providers are omitted so the model is never offered a
   * capability that cannot run on this host.
   */
  readiness?: Readonly<Record<string, string>>;
  /** Provider family filter; omit for all registered capabilities. */
  families?: ReadonlyArray<RegisteredDriver["family"]>;
}

/**
 * Records a finished provider execution into the durable SQLite ledger:
 * one fact per observation (bounded text, source = provider id, evidence
 * ref = the execution's evidence path) and machine-provenance coverage
 * rows (attempted → gap → covered, in that overwrite order). No-op when
 * there is no armed engagement for the cwd or the run did not produce
 * results. This is what makes coverageFrontier/listFacts production data
 * instead of test-only structures.
 */
export async function recordExecutionInLedger(
  execution: ReconExecution,
  cwd: string,
): Promise<{ ledgerFacts: number; ledgerCoverage: number } | null> {
  if (execution.status !== "success" && execution.status !== "partial") return null;
  const engagement = await loadEngagement(cwd);
  if (!engagement) return null;

  const store = new SQLiteEvidenceStore(defaultEvidenceDbPath(cwd));
  store.initSync();
  try {
    let ledgerFacts = 0;
    for (const item of execution.observations.slice(0, 200)) {
      let attributes = "";
      try {
        attributes = JSON.stringify(item.attributes) ?? "";
      } catch {
        attributes = "";
      }
      store.addFact({
        engagementId: engagement.id,
        kind: item.kind,
        // Observation attributes can accidentally carry credential-shaped
        // values; facts are durable and exported, so redact at write time.
        subject: redactSecrets(item.target).slice(0, 300),
        text: redactSecrets(`${item.kind} ${attributes}`).slice(0, 500).trim(),
        source: execution.provider.id,
        evidenceRef: execution.evidencePath,
      });
      ledgerFacts += 1;
    }

    let ledgerCoverage = 0;
    const writeCoverage = (targets: readonly string[], status: "attempted" | "gap" | "covered") => {
      for (const surface of targets) {
        store.upsertCoverage({
          engagementId: engagement.id,
          surface,
          riskClass: execution.capability,
          status,
          provenance: "machine",
          detail: execution.invocationId,
        });
        ledgerCoverage += 1;
      }
    };
    writeCoverage(execution.coverage.attempted, "attempted");
    writeCoverage(execution.coverage.unresolved, "gap");
    writeCoverage(execution.coverage.completed, "covered");
    return { ledgerFacts, ledgerCoverage };
  } finally {
    store.close();
  }
}

/** Builds one tool per registered capability. */
export function createProviderTools(options: ProviderToolOptions = {}): Record<string, ToolDefinition> {
  const tools: Record<string, ToolDefinition> = {};
  for (const entry of registeredDrivers()) {
    if (options.families && !options.families.includes(entry.family)) continue;
    const natural = providerToolName(entry);
    const name = options.reservedNames?.has(natural) ? `provider_${natural}` : natural;
    if (options.readiness) {
      const state = options.readiness[entry.driver.id];
      if (state && state !== "validated" && state !== "available") continue;
    }
    tools[name] = {
      name,
      description: describe(entry),
      parameters: closeSchema(entry.driver.schema) as ToolDefinition["parameters"],
      execute: async (args, cwd, signal, invocation) => {
        const invocationId = invocation?.invocationId
          ?? `${entry.family}-${createHash("sha256").update(`${name}:${JSON.stringify(args)}:${Date.now()}`).digest("hex").slice(0, 16)}`;
        const executionCwd = options.cwd ?? cwd ?? process.cwd();
        const execution = await executeReconCapability({
          capability: entry.driver.capability,
          providerId: entry.driver.id,
          arguments: args,
          invocationId,
          cwd: executionCwd,
          ...(signal ? { signal } : {}),
        }, options.deps);
        let ledgerMeta: { ledgerFacts: number; ledgerCoverage: number } | null = null;
        let ledgerError: string | undefined;
        try {
          ledgerMeta = await recordExecutionInLedger(execution, executionCwd);
        } catch (ledgerFailure) {
          ledgerError = (ledgerFailure instanceof Error ? ledgerFailure.message : String(ledgerFailure)).slice(0, 300);
        }
        return {
          output: render(execution),
          status: toolStatus(execution),
          metadata: {
            capability: entry.driver.capability,
            provider: entry.driver.id,
            invocationId,
            observations: execution.observations.length,
            coverage: execution.coverage,
            artifacts: execution.artifacts,
            evidencePath: execution.evidencePath,
            ...(ledgerMeta ? ledgerMeta : {}),
            ...(ledgerError ? { ledgerError } : {}),
            ...(execution.installPlan ? { installPlan: execution.installPlan } : {}),
          },
        };
      },
    };
  }
  return tools;
}

interface ReadinessRow {
  provider: string;
  family: string;
  capability: string;
  state: string;
  version?: string;
  path?: string;
  reason?: string;
  installCommand?: string;
}

/** Live readiness matrix: which providers can actually run on this host. */
export async function providerReadinessReport(
  entries: readonly RegisteredDriver[] = registeredDrivers(),
  resolve: (requirement: ToolRequirement) => ResolvedTool = requirement => resolveTool(requirement),
): Promise<ReadinessRow[]> {
  const rows: ReadinessRow[] = [];
  for (const entry of entries) {
    const requirement = entry.requirement;
    const resolved = resolve(requirement);
    const check = await checkToolVersion(resolved, requirement.versionArgs, requirement.versionPattern);
    const plan = resolved.executablePath ? null : planInstall(requirement);
    rows.push({
      provider: entry.driver.id,
      family: entry.family,
      capability: entry.driver.capability,
      state: check.state,
      ...(check.version ? { version: check.version } : {}),
      ...(resolved.executablePath ? { path: resolved.executablePath } : {}),
      ...(check.reason ? { reason: check.reason } : {}),
      ...(plan?.argv ? { installCommand: plan.argv.join(" ") } : {}),
    });
  }
  return rows.sort((left, right) => left.capability.localeCompare(right.capability) || left.provider.localeCompare(right.provider));
}

/** Renders the readiness matrix for the model. */
export async function renderReadinessReport(): Promise<string> {
  const rows = await providerReadinessReport();
  const host = detectHost();
  const managers = availablePackageManagers();
  const lines = [
    `host: ${host.platform}/${host.arch} · package managers: ${managers.join(", ") || "none"}`,
    `providers: ${rows.filter(row => row.state === "validated" || row.state === "available").length}/${rows.length} usable`,
    "",
  ];
  for (const row of rows) {
    lines.push(`${row.state.padEnd(12)} ${row.provider.padEnd(16)} ${row.capability}${row.version ? ` v${row.version}` : ""}`);
    if (row.reason) lines.push(`             reason: ${row.reason}`);
    if (row.installCommand) lines.push(`             install: ${row.installCommand}`);
  }
  return lines.join("\n");
}

export function createProviderStatusTool(): ToolDefinition {
  return {
    name: "provider_status",
    description:
      "Report which offensive providers are usable on this host: version, absolute path, and the exact install command for any that are absent. Read-only. Use before planning a capability so an unavailable provider is discovered before an execution is attempted.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    execute: async () => ({ output: await renderReadinessReport(), status: "success" as const }),
  };
}

/**
 * Install planning tool.
 *
 * Deliberately cannot install. Installing software is the one action that
 * requires explicit operator consent, so this tool returns the exact command
 * for the operator to approve — it never spawns a package manager itself.
 */
export function createProviderInstallPlanTool(): ToolDefinition {
  return {
    name: "provider_install_plan",
    description:
      "Return the exact install command for an absent provider on this host, plus the verification that will confirm it afterwards. Does not install anything: installing software requires explicit operator consent, so present the plan and wait for approval.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        provider: {
          type: "string",
          minLength: 1,
          maxLength: 64,
          description: "Provider id, for example dnsx, ffuf, aapt2 or apksigner.",
        },
      },
      required: ["provider"],
    },
    execute: async (args) => {
      const provider = String(args.provider ?? "").trim();
      const entry = registeredDrivers().find(candidate => candidate.driver.id === provider);
      if (!entry) {
        const known = [...new Set(registeredDrivers().map(candidate => candidate.driver.id))].sort();
        return {
          output: `Error: unknown provider '${provider}'. Known providers: ${known.join(", ")}`,
          status: "invalid_arguments" as const,
        };
      }
      const resolved = resolveTool(entry.requirement);
      if (resolved.executablePath) {
        return {
          output: `${provider} is already installed at ${resolved.executablePath}; no install is needed.`,
          status: "success" as const,
        };
      }
      const plan = planInstall(entry.requirement, detectHost());
      const lines = [
        "=== CONSENT REQUIRED ===",
        `provider: ${provider}`,
        `capability: ${entry.driver.capability}`,
        `host: ${detectHost().platform}/${detectHost().arch}`,
        `description: ${plan.description}`,
      ];
      if (plan.argv) lines.push(`command: ${plan.argv.join(" ")}`);
      if (plan.manualInstructions) lines.push(`manual: ${plan.manualInstructions}`);
      if (plan.requiresElevation) lines.push("elevation: required");
      if (plan.estimatedBytes) lines.push(`download: ~${Math.round(plan.estimatedBytes / 1_000_000)} MB`);
      if (resolved.missingEnv.length) lines.push(`missing environment: ${resolved.missingEnv.join(", ")}`);
      lines.push("This tool does not install anything. Present this plan and wait for explicit operator approval.");
      return { output: lines.join("\n"), status: "success" as const, metadata: { provider, plan } };
    },
  };
}
