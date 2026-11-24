import type { ToolDefinition, ToolParameterSchema } from "../core/types";
import { createHash } from "node:crypto";
import { RECON_DRIVERS, type ReconDriver } from "../security/providers/reconDrivers";
import { executeReconCapability, type ReconExecution, type ReconExecutionDeps } from "../security/runtime/reconExecutor";

/** Compact, model-facing rendering: bounded observations plus the artifact pointer. */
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
  const coverage = execution.coverage;
  lines.push(`coverage: completed ${coverage.completed.length}/${coverage.intended.length} · unresolved ${coverage.unresolved.length} · skipped ${coverage.skipped.length}`);
  if (coverage.unresolved.length) lines.push(`unresolved: ${coverage.unresolved.slice(0, 20).join(", ")}`);
  if (coverage.skipped.length) lines.push(`skipped (out of scope): ${coverage.skipped.slice(0, 20).join(", ")}`);
  if (coverage.blindSpots.length) lines.push(`blind spots: ${coverage.blindSpots.join("; ")}`);

  if (execution.observations.length) {
    lines.push(`observations (${execution.observations.length}):`);
    for (const item of execution.observations.slice(0, 60)) {
      lines.push(`  - [${item.confidence}] ${item.kind} ${item.target} ${JSON.stringify(item.attributes)}`);
    }
    if (execution.observations.length > 60) lines.push(`  … ${execution.observations.length - 60} more in the evidence artifact`);
  }
  for (const artifact of execution.artifacts) lines.push(`artifact ${artifact.kind}: ${artifact.path} sha256=${artifact.sha256} bytes=${artifact.sizeBytes}`);
  if (execution.evidencePath) lines.push(`evidence: ${execution.evidencePath}`);
  lines.push(`budget: requests ${execution.budget.actual.requests}/${execution.budget.reserved.requests} · time ${execution.budget.actual.durationMs}/${execution.budget.reserved.durationMs}ms · data ${execution.budget.actual.dataBytes}B`);
  if (execution.suggestedNextActions.length) {
    lines.push("next actions:");
    for (const action of execution.suggestedNextActions) {
      lines.push(`  - ${action.capability}: ${action.rationale} · args ${JSON.stringify(action.arguments)}`);
    }
  }
  return lines.join("\n");
}

function description(driver: ReconDriver): string {
  const details: Record<string, string> = {
    "subdomains.passive": "Passively enumerate subdomains from public sources. Sends no packets to the target. Results are candidates that still require DNS or HTTP verification before use. Discovered hosts outside the engagement scope are recorded as skipped coverage and are not probed.",
    "dns.resolve": "Resolve A/AAAA/CNAME/MX/NS/TXT/SOA/CAA/SRV records for in-scope names. Use before any HTTP probe so dead hosts do not consume budget. Unresolved names are reported explicitly rather than silently dropped.",
    "http.probe": "Probe in-scope hosts for live HTTP(S) services and capture status, title, server, technology, TLS subject/issuer/SAN and redirects. Use on hosts already verified to resolve.",
    "web.crawl": "Crawl a live web target and enumerate reachable routes, forms and JavaScript-extracted endpoints. One seed URL per invocation.",
    "network.ports": "Discover open TCP ports on in-scope hosts. Open ports are observations, not identified services; identify the protocol afterwards with http_probe or a service-specific probe.",
    "web.content-discovery": "Fuzz paths under a base URL with an operator-supplied wordlist reference. The wordlist must be a bare filename inside the configured wordlist directory; paths and shell fragments are rejected.",
    "vulnerabilities.scan": "Run bounded nuclei templates against in-scope targets. Every match is a lead requiring independent effect-specific verification before it becomes a finding.",
    "internet.assets": "Query third-party asset search engines. Results are candidate assets, never in-scope by default, and are not probed automatically.",
  };
  return `${details[driver.capability] ?? driver.displayName} Executes the ${driver.displayName} provider through the engagement authorization gate, writes raw stdout/stderr artifacts with SHA-256, salvages complete records from malformed or truncated output, and reports exact coverage. Effects: ${driver.effects.join(", ")}.`;
}

function annotate(schema: ToolParameterSchema): ToolSchema {
  return {
    type: "object",
    additionalProperties: false,
    properties: schema.properties ?? {},
    ...(schema.required ? { required: schema.required } : {}),
    ...(schema.minProperties !== undefined ? { minProperties: schema.minProperties } : {}),
    ...(schema.maxProperties !== undefined ? { maxProperties: schema.maxProperties } : {}),
  } as ToolSchema;
}

interface ToolSchema extends ToolParameterSchema {
  additionalProperties: false;
  properties: Record<string, ToolParameterSchema>;
}

export interface ReconToolOptions {
  deps?: ReconExecutionDeps;
  cwd?: string;
}

/**
 * Model-facing tools for every recon capability. One tool per operation, a
 * closed schema, no raw provider flags, and a stable envelope. Provider
 * readiness is enforced at execution time so a missing binary produces an
 * actionable prerequisite instead of a crash.
 */
export function createReconProviderTools(options: ReconToolOptions = {}): Record<string, ToolDefinition> {
  const tools: Record<string, ToolDefinition> = {};
  for (const driver of RECON_DRIVERS) {
    const name = `recon_${driver.capability.replace(/[^a-z]+/gi, "_")}`;
    tools[name] = {
      name,
      description: description(driver),
      parameters: annotate(driver.schema) as ToolDefinition["parameters"],
      execute: async (args, cwd, signal, invocation) => {
        const invocationId = invocation?.invocationId
          ?? `recon-${createHash("sha256").update(`${name}:${JSON.stringify(args)}:${Date.now()}`).digest("hex").slice(0, 16)}`;
        const execution = await executeReconCapability({
          capability: driver.capability,
          providerId: driver.id,
          arguments: args,
          invocationId,
          cwd: options.cwd ?? cwd ?? process.cwd(),
          ...(signal ? { signal } : {}),
        }, options.deps);
        const output = render(execution);
        const status = execution.status === "success" ? "success"
          : execution.status === "empty" ? "success"
          : execution.status === "partial" ? "partial"
          : execution.status === "timed_out" ? "timed_out"
          : execution.status === "cancelled" ? "cancelled"
          : execution.status === "blocked" ? "invalid_arguments"
          : "error";
        return { output, status, metadata: { capability: driver.capability, provider: driver.id, invocationId, observations: execution.observations.length, coverage: execution.coverage, artifacts: execution.artifacts, evidencePath: execution.evidencePath } };
      },
    };
  }
  return tools;
}

/** Readiness summary for the system prompt / capability surface. */
export function reconCapabilityNames(): string[] {
  return RECON_DRIVERS.map(driver => `recon_${driver.capability.replace(/[^a-z]+/gi, "_")}`);
}
