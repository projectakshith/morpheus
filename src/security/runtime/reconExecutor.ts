import path from "node:path";
import { existsSync } from "node:fs";
import fsp from "node:fs/promises";
import { createHash } from "node:crypto";
import { checkTarget, loadEngagement, type Engagement } from "../../core/engagement";
import { assertPublicResolution } from "../../core/network";
import { validateSchemaArguments, type ToolArgumentDiagnostic } from "../../core/toolArguments";
import { BudgetLedger, type RuntimeBudget } from "./budgetLedger";
import { runBoundedProcess, type BoundedProcessResult } from "./processRunner";
import type { NormalizedObservation, ProviderDriver, ProviderParseResult, NativeEgressTransport } from "../providers/types";
import { positiveKindsFor, resolveDriver } from "../providers/registry";
import {
  checkToolVersion,
  defaultWordlistRoot,
  detectHost,
  planInstall,
  resolveTool,
  type HostProfile,
  type InstallPlan,
  type ResolvedTool,
  type ToolRequirement,
} from "../providers/toolRegistry";
import { writeEvidenceFile, defaultEvidenceRoot } from "../../tools/security";
import type { Coverage } from "./contracts";
import { dispatchEgress, type EgressDispatch } from "./egressDispatch";
import { loadEgressProfile } from "./egressProfile";
import { preflightEgress, type EgressPreflightReceipt } from "./egressPreflight";
import { requestThroughEgress, type EgressCredential, type EgressRouteReceipt } from "./egressTransport";
import type { EgressProfile } from "./stealthEgress";

export type RunnerOutcome = "success" | "partial" | "empty" | "blocked" | "failed" | "timed_out" | "cancelled";

export interface ProviderDiagnostic {
  code: string;
  message: string;
  path?: string;
  correction?: string;
}

export interface SuggestedAction {
  capability: string;
  rationale: string;
  arguments: Record<string, unknown>;
}

export interface ReconExecution {
  schemaVersion: 1;
  invocationId: string;
  status: RunnerOutcome;
  capability: string;
  provider: { id: string; version?: string; parserVersion: string };
  summary: string;
  observations: NormalizedObservation[];
  counts: { observations: number; malformed: number; targetsAttempted: number; targetsResolved: number };
  coverage: Coverage;
  artifacts: Array<{ kind: string; path: string; sha256: string; sizeBytes: number }>;
  diagnostics: ProviderDiagnostic[];
  /** Present only when the provider binary is absent: how to obtain it here. */
  installPlan?: InstallPlan;
  /** Absolute binary actually executed, with the environment it required. */
  tool?: { path: string; source: string; env: Record<string, string> };
  suggestedNextActions: SuggestedAction[];
  budget: { reserved: RuntimeBudget; actual: RuntimeBudget };
  evidencePath?: string;
  /**
   * Present only when an egress profile was bound. Records the route the
   * invocation was authorized to use, with no endpoint or credential material.
   */
  egress?: EgressRouteReceipt;
  egressPreflight?: EgressPreflightReceipt;
  startedAt: string;
  completedAt: string;
}

export interface ReconExecutionDeps {
  loadEngagement?: (cwd: string) => Promise<Engagement | null>;
  resolveProviderTool?: (requirement: ToolRequirement) => ResolvedTool;
  verifyProviderTool?: (resolved: ResolvedTool, requirement: ToolRequirement) => Promise<{ state: string; version?: string; reason?: string }>;
  planProviderInstall?: (requirement: ToolRequirement) => InstallPlan;
  host?: HostProfile;
  runProcess?: typeof runBoundedProcess;
  resolveHost?: (host: string) => Promise<string[]>;
  evidenceRoot?: string;
  wordlistRoot?: string;
  ledgerFor?: (engagement: Engagement) => BudgetLedger;
  writeEvidence?: (host: string, payload: unknown, invocationId: string) => Promise<string>;
  now?: () => number;
  /**
   * The operator-configured route for this engagement. Absent keeps the
   * historical direct behaviour untouched; present makes every dispatch
   * fail closed when the provider cannot carry the bound route.
   */
  egress?: {
    profile: EgressProfile;
    /**
     * Resolves an opaque credential reference for an in-process route. An
     * in-process request never exposes a secret through `ps`, so a credentialed
     * route is usable here even though a spawned provider cannot take one.
     */
    resolveCredential?: (reference: string) => EgressCredential | null | Promise<EgressCredential | null>;
  };
  /**
   * Reads the engagement's stored route. Injectable so tests can supply one,
   * and so a caller never has to know where the profile lives.
   */
  loadEgressProfile?: (cwd: string) => Promise<EgressProfile | null>;
}

const DEFAULT_ARTIFACT_ROOT = () => path.join(defaultEvidenceRoot(), "_artifacts");

/** Default wall-clock ceiling for a local artifact read (APK, binary, tree). */
const LOCAL_ARTIFACT_TIMEOUT_MS = 120_000;

/**
 * Route failures raised by the egress layer. They are distinct from a provider
 * failure: nothing reached the target, so the execution is blocked and its
 * budget reservation is released rather than committed.
 */
const EGRESS_CODES = ["EGRESS_UNAVAILABLE", "EGRESS_UNSUPPORTED", "EGRESS_LEAK_DETECTED"] as const;
/** Default wall-clock ceiling for a network probe. */
const NETWORK_TIMEOUT_MS = 300_000;

/**
 * Hard output caps enforced by the process runner. The budget reservation uses
 * the same numbers, so what the ledger accounts is exactly what the process is
 * permitted to write.
 */
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = MAX_STDOUT_BYTES + MAX_STDERR_BYTES;
const MAX_DERIVED_FILES = 5000;
const MAX_DERIVED_FILE_BYTES = 8 * 1024 * 1024;
const MAX_DERIVED_TOTAL_BYTES = 128 * 1024 * 1024;

async function collectDerivedArtifacts(outputDirectory: string): Promise<{
  artifacts: ReconExecution["artifacts"];
  notes: string[];
}> {
  const artifacts: ReconExecution["artifacts"] = [];
  const notes: string[] = [];
  let totalBytes = 0;
  const root = await fsp.realpath(outputDirectory);

  const walk = async (directory: string, relativeDirectory: string): Promise<void> => {
    if (artifacts.length >= MAX_DERIVED_FILES || totalBytes >= MAX_DERIVED_TOTAL_BYTES) return;
    const entries = await fsp.readdir(directory, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (artifacts.length >= MAX_DERIVED_FILES || totalBytes >= MAX_DERIVED_TOTAL_BYTES) break;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(directory, entry.name);
      const relative = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absolute, relative);
        continue;
      }
      if (!entry.isFile()) continue;
      const real = await fsp.realpath(absolute);
      const realRelative = path.relative(root, real);
      if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) continue;
      const stat = await fsp.stat(real);
      if (stat.size > MAX_DERIVED_FILE_BYTES || totalBytes + stat.size > MAX_DERIVED_TOTAL_BYTES) {
        notes.push(`derived artifact omitted due to size cap: ${relative}`);
        continue;
      }
      const bytes = await fsp.readFile(real);
      artifacts.push({
        kind: "provider-derived",
        path: real,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.byteLength,
      });
      totalBytes += bytes.byteLength;
    }
  };

  await walk(root, "");
  if (artifacts.length >= MAX_DERIVED_FILES) notes.push(`derived artifact count capped at ${MAX_DERIVED_FILES}`);
  if (totalBytes >= MAX_DERIVED_TOTAL_BYTES) notes.push(`derived artifact bytes capped at ${MAX_DERIVED_TOTAL_BYTES}`);
  return { artifacts, notes };
}

const ledgers = new Map<string, BudgetLedger>();

function ledgerForEngagement(engagement: Engagement): BudgetLedger {
  const existing = ledgers.get(engagement.id);
  if (existing) return existing;
  const ledger = new BudgetLedger({
    requests: engagement.maxTotalRequests,
    durationMs: engagement.maxDurationMinutes * 60_000,
    dataBytes: 512 * 1024 * 1024,
    concurrency: engagement.maxRequestsPerSecond,
    targets: 10_000,
  });
  ledgers.set(engagement.id, ledger);
  return ledger;
}

/** Test hook: forget cached budgets so fixtures stay independent. */
export function resetBudgetLedgers(): void {
  ledgers.clear();
}

function emptyCoverage(intended: string[]): Coverage {
  return {
    schemaVersion: 1,
    intended: [...new Set(intended)].sort(),
    attempted: [],
    completed: [],
    skipped: [],
    unresolved: [],
    blindSpots: [],
  };
}

/** Replace only the exact runtime-injected argv suffix in persisted evidence. */
function sanitizedEvidenceArgv(argv: readonly string[], injected: readonly string[] | undefined): string[] {
  if (!injected?.length) return [...argv];
  const start = argv.length - injected.length;
  if (start >= 0 && injected.every((value, index) => argv[start + index] === value)) {
    return [...argv.slice(0, start), "[bound-egress]"];
  }
  // A provider must append the dispatch fragment. If it did not, preserve the
  // original argv rather than masking an unrelated user-controlled argument.
  return [...argv];
}

function hostOf(target: string): string {
  const raw = String(target ?? "").trim();
  try {
    return new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

async function defaultResolveHost(host: string): Promise<string[]> {
  const dns = await import("node:dns/promises");
  try {
    return (await dns.lookup(host, { all: true, verbatim: true })).map(item => item.address);
  } catch {
    return [];
  }
}

function scopeFilter(engagement: Engagement, targets: string[]): { allowed: string[]; rejected: Array<{ target: string; reason: string }> } {
  const allowed: string[] = [];
  const rejected: Array<{ target: string; reason: string }> = [];
  for (const target of targets) {
    const decision = checkTarget(engagement, target, "GET");
    if (decision.allowed) allowed.push(target);
    else rejected.push({ target, reason: decision.reason ?? "out of scope" });
  }
  return { allowed, rejected };
}

function suggest(driver: ProviderDriver, observations: NormalizedObservation[]): SuggestedAction[] {
  const suggestions: SuggestedAction[] = [];
  if (driver.capability === "subdomains.passive") {
    const hosts = observations.filter(item => item.kind === "subdomain").map(item => item.target).slice(0, 64);
    if (hosts.length) {
      suggestions.push({ capability: "dns.resolve", rationale: "verify passive subdomains resolve before any HTTP probe", arguments: { names: hosts } });
      suggestions.push({ capability: "http.probe", rationale: "fingerprint live HTTP services on confirmed hosts", arguments: { targets: hosts.slice(0, 32) } });
    }
  }
  if (driver.capability === "dns.resolve") {
    const hosts = observations.filter(item => item.kind === "dns_a" || item.kind === "dns_cname").map(item => item.target).slice(0, 64);
    if (hosts.length) suggestions.push({ capability: "http.probe", rationale: "resolved hosts are candidates for HTTP fingerprinting", arguments: { targets: hosts.slice(0, 32) } });
  }
  if (driver.capability === "http.probe") {
    const urls = observations.filter(item => item.kind === "http_service").map(item => item.target).slice(0, 32);
    if (urls.length) {
      suggestions.push({ capability: "web.crawl", rationale: "enumerate routes and parameters on responding services", arguments: { targets: urls.slice(0, 8) } });
      suggestions.push({ capability: "vulnerabilities.scan", rationale: "template-driven lead discovery on live services", arguments: { targets: urls.slice(0, 8), severity: ["high", "critical"] } });
    }
  }
  if (driver.capability === "network.ports") {
    const services = observations.filter(item => item.kind === "open_port").map(item => {
      const host = String(item.attributes.host ?? "");
      const port = Number(item.attributes.port);
      return port === 443 || port === 8443 ? `https://${host}:${port}` : port === 80 || port === 8080 ? `http://${host}:${port}` : "";
    }).filter(Boolean).slice(0, 32);
    if (services.length) suggestions.push({ capability: "http.probe", rationale: "identify protocols on open ports", arguments: { targets: services } });
    suggestions.push({ capability: "network.ports", rationale: "expand to the wider port set for unresolved hosts", arguments: { hosts: [...new Set(observations.map(item => String(item.attributes.host ?? "")))].slice(0, 16), topPorts: "1000" } });
  }
  if (driver.capability === "web.crawl") {
    const routes = observations.filter(item => item.kind === "web_route").map(item => item.target).slice(0, 32);
    if (routes.length) suggestions.push({ capability: "vulnerabilities.scan", rationale: "crawled routes are the template scan surface", arguments: { targets: routes.slice(0, 16), severity: ["medium", "high", "critical"] } });
  }
  if (driver.capability === "vulnerabilities.scan") {
    suggestions.push({ capability: "http.probe", rationale: "verify each template match with an independent request", arguments: { targets: [...new Set(observations.map(item => item.target))].slice(0, 16) } });
  }
  return suggestions;
}

function diagnosticFromValidation(items: ToolArgumentDiagnostic[]): ProviderDiagnostic[] {
  return items.map(item => ({
    code: item.code,
    message: item.message,
    path: item.path || "/",
    ...(item.correction ? { correction: item.correction } : {}),
  }));
}

function blocked(invocation: string, capability: string, providerId: string, diagnostics: ProviderDiagnostic[], coverage?: Coverage): ReconExecution {
  const now = new Date().toISOString();
  return {
    schemaVersion: 1,
    invocationId: invocation,
    status: "blocked",
    capability,
    provider: { id: providerId, parserVersion: "1" },
    summary: diagnostics.map(item => `${item.code}: ${item.message}`).join("; ") || "Execution blocked.",
    observations: [],
    counts: { observations: 0, malformed: 0, targetsAttempted: 0, targetsResolved: 0 },
    coverage: coverage ?? emptyCoverage([]),
    artifacts: [],
    diagnostics,
    suggestedNextActions: [],
    budget: { reserved: { requests: 0, durationMs: 0, dataBytes: 0, concurrency: 0, targets: 0 }, actual: { requests: 0, durationMs: 0, dataBytes: 0, concurrency: 0, targets: 0 } },
    startedAt: now,
    completedAt: now,
  };
}

export interface ReconExecutionRequest {
  capability: string;
  providerId?: string;
  arguments: Record<string, unknown>;
  cwd?: string;
  invocationId: string;
  signal?: AbortSignal;
}

/**
 * Runs one recon capability end to end: scope, validation, provider readiness,
 * budget reservation, bounded execution, artifact persistence, salvage,
 * normalization, and coverage accounting.
 */
export async function executeReconCapability(
  request: ReconExecutionRequest,
  deps: ReconExecutionDeps = {},
): Promise<ReconExecution> {
  const cwd = request.cwd ?? process.cwd();
  const load = deps.loadEngagement ?? loadEngagement;
  const engagement = await load(cwd);
  if (!engagement) {
    return blocked(request.invocationId, request.capability, request.providerId ?? "none", [{
      code: "NO_ENGAGEMENT",
      message: "No engagement scope found in this workspace.",
      correction: "Arm an engagement with /attack <target> before executing providers.",
    }]);
  }

  const registered = resolveDriver(request.capability, request.providerId);
  const driver = registered?.driver;
  if (!driver) {
    return blocked(request.invocationId, request.capability, request.providerId ?? "none", [{
      code: "UNKNOWN_CAPABILITY",
      message: `No provider driver implements ${request.capability}.`,
      correction: "Choose a capability listed by the capability catalog.",
    }]);
  }

  const validation = validateSchemaArguments(driver.schema, request.arguments);
  if (validation.length) {
    return blocked(request.invocationId, driver.capability, driver.id, diagnosticFromValidation(validation));
  }

  // Resolve the real binary for this host, then verify it is the program we
  // think it is. A path that resolves but reports the wrong version string is a
  // name collision, not a ready provider.
  const requirement = registered!.requirement;
  // A native provider runs in-process, so there is no binary to resolve and no
  // version banner to fingerprint. Verification must stay available on a host
  // where the scanner that produced the lead was never installed.
  const native = driver.native;
  let resolved: ResolvedTool;
  let readiness: { state: string; version?: string; reason?: string };
  if (native) {
    resolved = {
      tool: driver.id,
      executablePath: null,
      executable: driver.id,
      env: {},
      missingEnv: [],
      source: "not-found",
      notes: ["native provider runs in-process"],
    };
    readiness = { state: "validated", version: `native-${driver.parserVersion}` };
  } else {
    resolved = (deps.resolveProviderTool ?? ((item) => resolveTool(item)))(requirement);
    const verify = deps.verifyProviderTool
      ?? ((item: ResolvedTool, req: ToolRequirement) =>
          checkToolVersion(item, req.versionArgs, req.versionPattern));
    readiness = await verify(resolved, requirement);
  }

  if (readiness.state !== "validated" && readiness.state !== "available") {
    const plan = resolved.executablePath
      ? undefined
      : (deps.planProviderInstall ?? ((item) => planInstall(item, deps.host ?? detectHost())))(requirement);
    const execution = blocked(request.invocationId, driver.capability, driver.id, [{
      code: readiness.state === "wrong-binary" ? "WRONG_BINARY" : "PROVIDER_UNAVAILABLE",
      message: `${driver.displayName} is not usable: ${readiness.reason ?? "unknown reason"}.`,
      correction: plan?.argv
        ? `Approve the install plan: ${plan.argv.join(" ")}`
        : plan?.manualInstructions
          ?? `Install ${driver.executable} or select another provider for ${driver.capability}.`,
    }]);
    if (plan) execution.installPlan = plan;
    return execution;
  }

  // katana accepts one seed per invocation; the driver reports the effective set.
  const toolVersion = readiness.version;

  // Build exactly once. File-producing providers need their destination while
  // constructing argv; rebuilding later could change targets after scope and
  // budget checks have already trusted the first invocation.
  const artifactDirectory = path.join(deps.evidenceRoot ?? DEFAULT_ARTIFACT_ROOT(), request.invocationId);
  const outputDirectory = path.join(artifactDirectory, "derived");
  try {
    await fsp.mkdir(outputDirectory, { recursive: true, mode: 0o700 });
  } catch (error) {
    return blocked(request.invocationId, driver.capability, driver.id, [{
      code: "ARTIFACT_DIRECTORY_FAILED",
      message: error instanceof Error ? error.message : String(error),
      correction: "Choose a writable evidence directory and retry.",
    }]);
  }

  // The route is resolved once per invocation. An explicit caller binding wins;
  // otherwise the engagement's stored profile applies. A stored profile that is
  // unreadable or invalid blocks, because treating a broken configuration as
  // "no route" would turn a typo into unexpected direct traffic.
  let profile = deps.egress?.profile;
  if (!profile) {
    try {
      profile = (await (deps.loadEgressProfile ?? loadEgressProfile)(cwd)) ?? undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = message.startsWith("EGRESS_") ? message.slice(0, message.indexOf(":")) : "EGRESS_PROFILE_INVALID";
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code,
        message: message.slice(code.length + 1).trim() || message,
        correction: "Fix or remove .morpheus/egress.json; a broken route is never treated as direct.",
      }]);
    }
  }

  // Dispatch is decided before the provider builds its argv, because the route
  // the invocation is authorized to use is an input to that build. A provider
  // that cannot carry the bound route is refused here, before any spawn.
  let egressDispatch: EgressDispatch | undefined;
  let egressPreflight: EgressPreflightReceipt | undefined;
  if (profile && !driver.localOnly) {
    const decision = dispatchEgress({
      profile,
      egress: driver.egress,
      args: request.arguments,
    });
    if (!decision.allowed) {
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code: decision.code,
        message: decision.message,
        correction: "Select a provider that can carry the bound egress route, or bind a profile this provider supports.",
      }]);
    }
    egressDispatch = decision.dispatch;
    try {
      egressPreflight = preflightEgress({
        profile,
        egress: driver.egress!,
        ...(deps.now ? { now: deps.now() } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = message.startsWith("EGRESS_") ? message.slice(0, message.indexOf(":")) : "EGRESS_UNAVAILABLE";
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code,
        message: message.slice(code.length + 1).trim() || message,
        correction: "Repair the bound egress route before retrying; direct fallback is disabled.",
      }]);
    }
  }
  const egress: EgressRouteReceipt | undefined = egressDispatch?.receipt;

  /**
   * Binds the authorized route to an in-process request function.
   *
   * Only the validated binding is used, so the request cannot be rerouted by
   * provider arguments, ambient proxy variables, or anything the model wrote.
   * A route failure surfaces as an EGRESS_* error and never as a direct request.
   */
  const nativeEgress: NativeEgressTransport | undefined = egressDispatch
    ? {
        async request(input) {
          const result = await requestThroughEgress(
            {
              url: input.url,
              method: input.method,
              timeoutMs: input.timeoutMs,
              maxBodyBytes: input.maxBodyBytes,
              ...(input.body !== undefined ? { body: input.body } : {}),
              ...(input.headers ? { headers: input.headers } : {}),
            },
            {
              binding: egressDispatch!.binding,
              ...(deps.egress?.resolveCredential ? { resolveCredential: deps.egress.resolveCredential } : {}),
              ...(input.signal ? { signal: input.signal } : {}),
            },
          );
          return {
            status: result.response.status,
            text: result.response.text,
            bodySha256: result.response.bodySha256,
            bodyLength: result.response.bodyLength,
            truncated: result.response.truncated,
            headers: result.response.headers,
          };
        },
      }
    : undefined;

  let invocation;
  try {
    invocation = driver.build(request.arguments, {
      workspaceRoot: cwd,
      wordlistRoot: deps.wordlistRoot ?? defaultWordlistRoot(),
      outputRoot: outputDirectory,
      ...(egressDispatch ? { egress: egressDispatch } : {}),
    });
  } catch (error) {
    return blocked(request.invocationId, driver.capability, driver.id, [{
      code: "SEMANTIC_ERROR",
      message: error instanceof Error ? error.message : String(error),
      correction: "Correct the argument values and retry once.",
    }]);
  }

  const coverage = emptyCoverage(invocation.targets);

  // Local-artifact drivers (Android packages, binaries, source trees) never
  // touch the network. Their targets are workspace files, so the authority
  // check is containment in the engagement workspace — not host scope — and
  // the private-resolution guard must not run against a filesystem path.
  const localArtifact = driver.localArtifact === true;
  const localOnly = driver.localOnly === true;
  let scopedTargets: string[];
  if (localOnly) {
    // Offline providers use a synthetic coverage target. It is not a host and
    // must never pass through engagement host authorization or DNS guards.
    scopedTargets = [...invocation.targets];
  } else if (localArtifact) {
    const workspaceRoot = path.resolve(cwd);
    const allowed: string[] = [];
    const rejected: Array<{ target: string; reason: string }> = [];
    for (const target of invocation.targets) {
      const absolute = path.resolve(target);
      const relative = path.relative(workspaceRoot, absolute);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        rejected.push({ target, reason: "outside the engagement workspace" });
      } else if (!existsSync(absolute)) {
        rejected.push({ target, reason: "artifact not found in the engagement workspace" });
      } else {
        allowed.push(absolute);
      }
    }
    for (const item of rejected) coverage.skipped.push(item.target);
    if (!allowed.length) {
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code: "ARTIFACT_UNAVAILABLE",
        message: `No artifact target is usable: ${rejected.map(item => `${item.target} (${item.reason})`).join("; ")}.`,
        correction: "Place the package inside the engagement workspace and pass its relative path.",
      }], coverage);
    }
    scopedTargets = allowed;
  } else {
    const scoped = scopeFilter(engagement, invocation.targets);
    for (const rejected of scoped.rejected) coverage.skipped.push(rejected.target);
    if (!scoped.allowed.length) {
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code: "OUT_OF_SCOPE",
        message: `Every target is outside the engagement: ${scoped.rejected.map(item => `${item.target} (${item.reason})`).join("; ")}.`,
        correction: "Use a host inside the recorded engagement scope.",
      }], coverage);
    }
    scopedTargets = scoped.allowed;
  }

  if (!driver.effects.every(effect => effect === "observe" || effect === "external")) {
    const permitted = new Set(engagement.permittedEffects.map(effect => effect === "read-only" ? "read" : effect));
    const denied = driver.effects.filter(effect => !permitted.has(effect));
    if (denied.length) {
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code: "EFFECT_NOT_PERMITTED",
        message: `Engagement does not permit effects: ${denied.join(", ")}.`,
        correction: "Arm the engagement with the required permitted effects.",
      }], coverage);
    }
  }

  if (!localArtifact && !localOnly && !engagement.allowPrivateTargets && driver.capability !== "subdomains.passive" && driver.capability !== "internet.assets") {
    const resolve = deps.resolveHost ?? defaultResolveHost;
    for (const target of scopedTargets) {
      // dns.verify must receive NXDOMAIN/SERVFAIL itself so it can preserve the
      // distinction in its finding. Running the generic preflight first would
      // convert both into an executor exception and lose DNS-verifier evidence.
      if (driver.capability === "web.content-discovery" || driver.capability === "dns.verify") break;
      await assertPublicResolution(hostOf(target), engagement, { resolveHost: resolve });
    }
  }

  const ledger = deps.ledgerFor ? deps.ledgerFor(engagement) : ledgerForEngagement(engagement);
  const reservationId = `${driver.id}:${request.invocationId}`;
  const ceiling = Math.min(driver.requestCeiling(request.arguments), engagement.maxTotalRequests);
  const available = ledger.snapshot().available;

  // Wall time is an upper bound already enforced by the process timeout, so a
  // reservation larger than what remains is clamped: near the end of an
  // engagement window a two-second local read must still run.
  //
  // Requests, targets and data are hard promises about work the provider will
  // perform. Clamping them would let a process consume more than it reserved,
  // so an insufficient amount blocks instead.
  const defaultTimeout = driver.localArtifact || driver.localOnly ? LOCAL_ARTIFACT_TIMEOUT_MS : NETWORK_TIMEOUT_MS;
  const requestedDuration = Number(request.arguments.timeoutMs ?? defaultTimeout) + 5_000;
  const reservedDuration = Math.max(0, Math.min(requestedDuration, available.durationMs));

  const requestedRequests = Math.max(1, ceiling);
  const requestedConcurrency = Math.max(1, Math.min(
    Number(request.arguments.concurrency ?? 4),
    engagement.maxRequestsPerSecond,
  ));

  // Requests and targets are promises about work the provider will perform, so
  // an insufficient amount blocks. Data is an output cap the runner enforces,
  // so it is clamped to whatever remains.
  const insufficient: string[] = [];
  if (available.requests < requestedRequests) insufficient.push(`requests need ${requestedRequests}, ${available.requests} remain`);
  if (available.targets < scopedTargets.length) insufficient.push(`targets need ${scopedTargets.length}, ${available.targets} remain`);
  if (available.durationMs <= 0) insufficient.push("no wall time remains");
  if (available.dataBytes <= 0) insufficient.push("no output byte allowance remains");

  if (insufficient.length) {
    return blocked(request.invocationId, driver.capability, driver.id, [{
      code: "BUDGET_EXCEEDED",
      message: `Engagement budget insufficient: ${insufficient.join("; ")}.`,
      correction: "Reduce the request scope or start a new engagement budget.",
    }], coverage);
  }

  const amount: RuntimeBudget = {
    requests: requestedRequests,
    durationMs: reservedDuration,
    dataBytes: Math.min(MAX_OUTPUT_BYTES, available.dataBytes),
    concurrency: requestedConcurrency,
    targets: scopedTargets.length,
  };
  try {
    ledger.reserve(reservationId, amount);
  } catch (error) {
    return blocked(request.invocationId, driver.capability, driver.id, [{
      code: "BUDGET_EXCEEDED",
      message: error instanceof Error ? error.message : String(error),
      correction: "Reduce the request scope or start a new engagement budget.",
    }], coverage);
  }

  const run = deps.runProcess ?? runBoundedProcess;
  const started = Date.now();
  let processResult: BoundedProcessResult | null = null;
  let failure: ProviderDiagnostic | undefined;
  // A native provider runs in-process, so there is no process to spawn and no
  // stdout to parse. It still consumes the same reserved budget.
  let nativeResult: ProviderParseResult | null = null;
  try {
    if (native) {
      nativeResult = await native.run({
        args: request.arguments,
        engagement,
        outputDirectory,
        workspaceRoot: cwd,
        // Only an explicitly injected resolver is forwarded. The executor's own
        // default resolver swallows failures into an empty array, which would
        // make "SERVFAIL" and "does not exist" indistinguishable to a verifier
        // that must tell them apart.
        ...(deps.resolveHost ? { resolveHost: deps.resolveHost } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        ...(nativeEgress ? { egress: nativeEgress } : {}),
      });
    } else {
      processResult = await run({
        executable: resolved.executablePath ?? resolved.executable,
        ...(Object.keys(resolved.env).length ? { env: { ...process.env, ...resolved.env } as Record<string, string> } : {}),
        argv: invocation.argv,
        artifactDirectory,
        timeoutMs: Number(request.arguments.timeoutMs ?? (driver.localArtifact ? LOCAL_ARTIFACT_TIMEOUT_MS : NETWORK_TIMEOUT_MS)),
        maxStdoutBytes: MAX_STDOUT_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
        ...(invocation.stdin === undefined ? {} : { stdin: invocation.stdin }),
        ...(request.signal ? { signal: request.signal } : {}),
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A bound route that could not deliver is not a provider failure. Nothing
    // touched the target, so report the route as the cause and give the budget
    // back instead of charging the engagement for work that never ran.
    const routeCode = EGRESS_CODES.find(candidate => message.startsWith(`${candidate}:`));
    if (routeCode) {
      try { ledger.release(reservationId); } catch { /* already settled */ }
      return blocked(request.invocationId, driver.capability, driver.id, [{
        code: routeCode,
        message: message.slice(routeCode.length + 1).trim() || message,
        correction: "Restore the bound egress route, or bind a profile this provider can carry.",
      }], coverage);
    }
    failure = {
      code: "EXECUTION_FAILED",
      message,
      correction: "The cause decides whether a retry is justified.",
    };
  }
  const elapsed = Math.max(0, Date.now() - started);

  const artifacts: ReconExecution["artifacts"] = [];
  let stdoutText = "";
  if (processResult) {
    const fs = await import("node:fs/promises");
    artifacts.push({ kind: "provider-stdout", path: processResult.stdout.path, sha256: processResult.stdout.sha256, sizeBytes: processResult.stdout.sizeBytes });
    artifacts.push({ kind: "provider-stderr", path: processResult.stderr.path, sha256: processResult.stderr.sha256, sizeBytes: processResult.stderr.sizeBytes });
    try {
      stdoutText = await fs.readFile(processResult.stdout.path, "utf8");
    } catch { stdoutText = ""; }
    if (processResult.status === "timed_out") failure = { code: "TIMEOUT", message: `${driver.displayName} exceeded its time budget.` };
    if (processResult.status === "cancelled") failure = { code: "CANCELLED", message: `${driver.displayName} was cancelled.` };
    if (processResult.status === "unavailable") failure = { code: "PROVIDER_UNAVAILABLE", message: processResult.error ?? `${driver.executable} missing.` };
    if (processResult.status === "failed" && !failure) {
      failure = {
        code: "NONZERO_EXIT",
        message: `${driver.displayName} exited ${processResult.exitCode ?? "unknown"}${processResult.stderr.sizeBytes ? "" : " with no stderr"}.`,
        correction: "Inspect the stderr artifact; the cause decides whether a retry is justified.",
      };
    }
  }

  let parsed: ProviderParseResult;
  if (nativeResult) {
    // Native providers produce their observations directly.
    parsed = nativeResult;
  } else {
  try {
    parsed = await driver.parse(stdoutText, {
      outputDirectory,
      artifactPath: scopedTargets[0],
      readFile: async (absolutePath: string, maxBytes: number) => {
        const resolvedPath = path.resolve(absolutePath);
        const relative = path.relative(outputDirectory, resolvedPath);
        // A driver may only read regular, non-symlink files inside the directory
        // this invocation owns. Lexical containment alone is insufficient when
        // provider output can contain links.
        if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
        try {
          const stat = await fsp.lstat(resolvedPath);
          if (!stat.isFile() || stat.isSymbolicLink()) return null;
          const realRoot = await fsp.realpath(outputDirectory);
          const realFile = await fsp.realpath(resolvedPath);
          const realRelative = path.relative(realRoot, realFile);
          if (realRelative.startsWith("..") || path.isAbsolute(realRelative)) return null;
          const handle = await fsp.open(realFile, "r");
          try {
            const buffer = Buffer.alloc(maxBytes);
            const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
            return buffer.subarray(0, bytesRead).toString("utf8");
          } finally {
            await handle.close();
          }
        } catch {
          return null;
        }
      },
      listFiles: async (absoluteDirectory: string) => {
        const resolvedDir = path.resolve(absoluteDirectory);
        const relative = path.relative(outputDirectory, resolvedDir);
        if (relative.startsWith("..") || path.isAbsolute(relative)) return [];
        const out: string[] = [];
        const walk = async (dir: string, prefix: string) => {
          let entries;
          try {
            entries = await fsp.readdir(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const entry of entries) {
            // Never follow links from provider-controlled output.
            if (entry.isSymbolicLink()) continue;
            const childRelative = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) await walk(path.join(dir, entry.name), childRelative);
            else if (entry.isFile()) out.push(childRelative);
          }
        };
        await walk(resolvedDir, "");
        return out.sort();
      },
    });
  } catch (error) {
    parsed = {
      observations: [],
      malformed: 1,
      notes: [`parser failed: ${error instanceof Error ? error.message : String(error)}`],
    };
    failure ??= { code: "PARSER_FAILURE", message: error instanceof Error ? error.message : String(error) };
  }
  }
  if (invocation.writesFiles) {
    try {
      const derived = await collectDerivedArtifacts(outputDirectory);
      artifacts.push(...derived.artifacts);
      parsed.notes.push(...derived.notes);
    } catch (error) {
      failure ??= { code: "DERIVED_ARTIFACTS_FAILED", message: error instanceof Error ? error.message : String(error) };
      parsed.notes.push(`derived artifact collection failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const target of scopedTargets) coverage.attempted.push(target);

  if (localArtifact) {
    // A local artifact is "completed" when the provider produced at least one
    // observation for it. Silence means the parse failed, not that it is clean.
    for (const target of scopedTargets) {
      if (parsed.observations.length > 0) coverage.completed.push(target);
      else coverage.unresolved.push(target);
    }
  } else {
    // A negative status record (NXDOMAIN/SERVFAIL) is not a resolution.
    const positive = positiveKindsFor(driver.capability);
    const resolvedTargets = new Set(parsed.observations
      .filter(item => (positive ? positive.includes(item.kind) : item.kind !== "dns_unresolved"))
      .map(item => hostOf(item.target)));
    for (const target of scopedTargets) {
      const host = hostOf(target);
      if (resolvedTargets.has(host)) coverage.completed.push(target);
      else coverage.unresolved.push(target);
    }
  }
  if (driver.capability === "subdomains.passive") coverage.blindSpots.push("passive sources miss hosts with no public record");
  if (parsed.malformed) coverage.blindSpots.push(`${parsed.malformed} unparseable provider record(s) were discarded`);

  const actual: RuntimeBudget = {
    requests: Math.min(amount.requests, Math.max(1, invocation.requests)),
    durationMs: Math.min(amount.durationMs, elapsed),
    dataBytes: Math.min(amount.dataBytes, (processResult?.stdout.sizeBytes ?? 0) + (processResult?.stderr.sizeBytes ?? 0)),
    concurrency: amount.concurrency,
    targets: coverage.attempted.length,
  };
  try { ledger.commit(reservationId, actual); } catch { ledger.release(reservationId); }

  const status: RunnerOutcome = failure
    ? (failure.code === "TIMEOUT" ? "timed_out" : failure.code === "CANCELLED" ? "cancelled" : parsed.observations.length ? "partial" : "failed")
    : parsed.observations.length ? "success" : "empty";

  const summaryParts = [
    `${driver.capability} via ${driver.displayName}`,
    `${parsed.observations.length} observation(s)`,
    `${coverage.completed.length}/${coverage.intended.length} target(s) completed`,
  ];
  if (parsed.malformed) summaryParts.push(`${parsed.malformed} malformed record(s) salvaged`);
  if (failure) summaryParts.push(failure.code);

  const completedAt = new Date().toISOString();
  const execution: ReconExecution = {
    schemaVersion: 1,
    invocationId: request.invocationId,
    status,
    capability: driver.capability,
    provider: { id: driver.id, ...(toolVersion ? { version: toolVersion } : {}), parserVersion: driver.parserVersion },
    summary: summaryParts.join(" · "),
    observations: parsed.observations,
    counts: {
      observations: parsed.observations.length,
      malformed: parsed.malformed,
      targetsAttempted: coverage.attempted.length,
      targetsResolved: coverage.completed.length,
    },
    coverage,
    artifacts,
    diagnostics: failure ? [failure] : [],
    tool: { path: resolved.executablePath ?? resolved.executable, source: resolved.source, env: resolved.env },
    suggestedNextActions: suggest(driver, parsed.observations),
    budget: { reserved: amount, actual },
    ...(egress ? { egress } : {}),
    ...(egressPreflight ? { egressPreflight } : {}),
    startedAt: new Date(started).toISOString(),
    completedAt,
  };

  try {
    const host = localArtifact ? path.basename(scopedTargets[0]) : hostOf(scopedTargets[0]);
    // Provider argv is useful evidence, but the bound proxy endpoint is route
    // configuration, not evidence. Replace only the exact runtime-injected
    // fragment; never serialize endpoint or credential material.
    const evidenceArgv = sanitizedEvidenceArgv(invocation.argv, egressDispatch?.proxyArgv);
    const persist = deps.writeEvidence ?? ((evidenceHost: string, payload: unknown, invocationId: string) =>
      writeEvidenceFile(evidenceHost, payload, defaultEvidenceRoot(), undefined, { invocationId, startedAt: started }));
    execution.evidencePath = await persist(host, {
      engagement: engagement.id,
      tool: driver.capability,
      provider: driver.id,
      invocationId: request.invocationId,
      status,
      summary: execution.summary,
      counts: execution.counts,
      coverage: execution.coverage,
      artifacts,
      argv: evidenceArgv,
      ...(egress ? { egress } : {}),
      ...(egressPreflight ? { egressPreflight } : {}),
      notes: [...invocation.notes, ...parsed.notes],
      observations: parsed.observations.slice(0, 500),
      budget: execution.budget,
      ...(failure ? { diagnostics: [failure] } : {}),
    }, request.invocationId);
  } catch (error) {
    execution.diagnostics.push({ code: "EVIDENCE_WRITE_FAILED", message: error instanceof Error ? error.message : String(error) });
    if (execution.status === "success") execution.status = "partial";
  }

  const digest = createHash("sha256").update(JSON.stringify(execution.observations)).digest("hex");
  execution.summary = `${execution.summary} · observations:${digest.slice(0, 12)}`;
  return execution;
}
