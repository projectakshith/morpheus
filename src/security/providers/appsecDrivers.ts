import path from "node:path";
import { observation, resolveInsideWorkspace } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Application-security drivers: web-server auditing, IaC, API specifications,
 * and a second dependency advisory source.
 *
 * Every parser below was written against output captured from the real binary
 * on this host (macOS arm64):
 *
 *   grype     0.122.1   dir:PATH -o json -q
 *   nikto     2.6.1     -host URL -Format json -output FILE -nointeractive
 *   checkov   3.4.6     -d DIR -o json --quiet --compact
 *   spectral  6.17.1    lint SPEC -f json
 *
 * The fixture files in test/fixtures/appsec are that captured output. Each one
 * contains a shape a guessed parser gets wrong: grype capitalizes severity
 * ("High"), nikto/checkov/spectral all return a top-level JSON ARRAY, spectral
 * severity is an INTEGER 0/1/2 with 0-based lines, and checkov leaves severity
 * null on real findings.
 */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseJson(text: string | null): { value: unknown; malformed: number; notes: string[] } {
  if (text === null) return { value: null, malformed: 0, notes: ["the provider report was not found"] };
  if (!text.trim()) return { value: null, malformed: 1, notes: ["the provider report was empty"] };
  try {
    return { value: JSON.parse(text), malformed: 0, notes: [] };
  } catch {
    return { value: null, malformed: 1, notes: ["the provider report was not valid JSON"] };
  }
}

async function readReport(
  context: Parameters<NonNullable<ProviderDriver["parse"]>>[1],
  filename: string,
  maxBytes = 32 * 1024 * 1024,
): Promise<string | null> {
  if (!context?.outputDirectory || !context.readFile) return null;
  return context.readFile(path.join(context.outputDirectory, filename), maxBytes);
}

const PATH_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: 512,
  description: "File or directory relative to the engagement workspace.",
} as const;

function targetPath(args: Record<string, unknown>, context: DriverBuildContext): string {
  return resolveInsideWorkspace(context.workspaceRoot, args.path, "path");
}

function outputRoot(context: DriverBuildContext, tool: string): string {
  if (!context.outputRoot) throw new Error(`${tool} needs a provider output directory.`);
  return context.outputRoot;
}

// ---------------------------------------------------------------------------
// grype
// ---------------------------------------------------------------------------

/** Normalizes a grype vulnerability report. Severity is preserved verbatim. */
export function parseGrypeReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  const root = asRecord(parsed.value);
  if (!Array.isArray(root.matches)) {
    return { observations: [], malformed: 1, notes: ["grype report had no matches array (a scan error is not a clean result)"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  const bySeverity: Record<string, number> = {};
  for (const matchValue of root.matches) {
    const match = asRecord(matchValue);
    const vuln = asRecord(match.vulnerability);
    const artifact = asRecord(match.artifact);
    const vulnerabilityId = str(vuln.id);
    const name = str(artifact.name);
    if (!vulnerabilityId || !name) { malformed += 1; continue; }
    const severity = str(vuln.severity) || "Unknown";
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
    const fix = asRecord(vuln.fix);
    const fixedVersions = asArray(fix.versions).map(String).filter(Boolean);
    const installedVersion = str(artifact.version);
    observations.push(observation("dependency_vulnerability", `${name}@${installedVersion}`, {
      vulnerabilityId,
      package: name,
      installedVersion,
      severity,
      ...(fixedVersions.length ? { fixedVersion: fixedVersions[0], fixedVersions } : {}),
      ...(str(fix.state) ? { status: str(fix.state) } : {}),
      ...(str(artifact.purl) ? { purl: str(artifact.purl) } : {}),
      ...(str(artifact.type) ? { ecosystem: str(artifact.type) } : {}),
      ...(str(vuln.dataSource) ? { dataSource: str(vuln.dataSource) } : {}),
      ...(str(vuln.namespace) ? { namespace: str(vuln.namespace) } : {}),
    }, observations.length));
  }
  observations.push(observation("vulnerability_scan_summary", "workspace", {
    vulnerabilities: observations.length,
    bySeverity,
    scanner: "grype",
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const grypeDriver: ProviderDriver = {
  id: "grype",
  capability: "dependencies.vulnerability-match",
  executable: "grype",
  parserVersion: "1",
  effects: ["read"],
  displayName: "grype",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: { path: PATH_SCHEMA },
    required: ["path"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    return {
      argv: [`dir:${target}`, "-o", "json", "-q"],
      targets: [target],
      requests: 1,
      notes: ["an advisory match is a lead; reachability and exploitability remain unproven"],
    };
  },
  parse(stdout): ProviderParseResult {
    return parseGrypeReport(stdout);
  },
};

// ---------------------------------------------------------------------------
// nikto
// ---------------------------------------------------------------------------

/**
 * Normalizes a nikto JSON report.
 *
 * nikto writes a top-level ARRAY of host objects, each with a `vulnerabilities`
 * array. `server_banner` is frequently null, which means "not identified" and
 * must not become an empty string.
 */
export function parseNiktoReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  if (!Array.isArray(parsed.value)) {
    return { observations: [], malformed: 1, notes: ["nikto report root was not an array"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  for (const hostValue of parsed.value) {
    const host = asRecord(hostValue);
    const hostname = str(host.host);
    const port = num(host.port);
    if (!hostname) { malformed += 1; continue; }
    const serverBanner = str(host.server_banner);
    observations.push(observation("web_server_profile", port ? `${hostname}:${port}` : hostname, {
      host: hostname,
      ...(str(host.ip) ? { ip: str(host.ip) } : {}),
      ...(port !== undefined ? { port } : {}),
      // A null banner is "not identified", never an empty string.
      ...(serverBanner ? { serverBanner } : {}),
      ...(str(host.start_time) ? { startTime: str(host.start_time) } : {}),
      ...(str(host.end_time) ? { endTime: str(host.end_time) } : {}),
    }, -1));
    asArray(host.vulnerabilities).forEach((vulnValue, index) => {
      const vuln = asRecord(vulnValue);
      const id = str(vuln.id);
      const message = str(vuln.msg);
      if (!id || !message) { malformed += 1; return; }
      observations.push(observation("web_server_finding", message, {
        id,
        message,
        ...(str(vuln.method) ? { method: str(vuln.method) } : {}),
        ...(str(vuln.url) ? { url: str(vuln.url) } : {}),
        ...(str(vuln.references) ? { references: str(vuln.references) } : {}),
        host: hostname,
        ...(port !== undefined ? { port } : {}),
      }, index));
    });
  }
  const findings = observations.filter(item => item.kind === "web_server_finding").length;
  observations.push(observation("web_server_scan_summary", "workspace", {
    hosts: observations.filter(item => item.kind === "web_server_profile").length,
    findings,
    scanner: "nikto",
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const niktoDriver: ProviderDriver = {
  id: "nikto",
  capability: "web.server-audit",
  executable: "nikto",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "nikto",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      host: { type: "string", format: "uri", minLength: 8, maxLength: 2048 },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["host"],
  },
  requestCeiling: () => 500,
  build(args, context): ProviderInvocation {
    const host = String(args.host ?? "").trim();
    if (!/^https?:\/\//i.test(host)) throw new Error("host must be an http:// or https:// URL.");
    const root = outputRoot(context, "nikto");
    const argv = ["-host", host];
    if (args.port !== undefined) {
      const port = Number(args.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be a valid TCP port.");
      argv.push("-port", String(port));
    }
    argv.push("-Format", "json", "-output", path.join(root, "nikto.json"), "-nointeractive");
    const timeout = Math.max(1, Math.round(Number(args.timeoutMs ?? 300_000) / 1000));
    argv.push("-maxtime", `${timeout}s`);
    return {
      argv,
      targets: [host],
      requests: 500,
      notes: ["nikto findings are server-fingerprint leads; verify each against a live response"],
      outputDirectory: root,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    const text = await readReport(context, "nikto.json");
    if (text === null) {
      return { observations: [], malformed: 0, notes: ["nikto produced no JSON report; treat the run as inconclusive"] };
    }
    return parseNiktoReport(text);
  },
};

// ---------------------------------------------------------------------------
// checkov
// ---------------------------------------------------------------------------

/**
 * Normalizes a checkov report.
 *
 * checkov writes a top-level ARRAY of per-framework results. Real failed checks
 * carry `severity: null`, so severity is omitted rather than invented.
 */
export function parseCheckovReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  if (!Array.isArray(parsed.value)) {
    return { observations: [], malformed: 1, notes: ["checkov report root was not an array"] };
  }
  const observations: NormalizedObservation[] = [];
  const notes: string[] = [...parsed.notes];
  let malformed = 0;
  let totalFailed = 0;
  let totalParsingErrors = 0;
  const byCheckType: Record<string, number> = {};

  for (const reportValue of parsed.value) {
    const report = asRecord(reportValue);
    const checkType = str(report.check_type) || "unknown";
    const results = asRecord(report.results);
    const summary = asRecord(report.summary);
    const parsingErrors = num(summary.parsing_errors) ?? 0;
    totalParsingErrors += parsingErrors;
    if (parsingErrors > 0) {
      notes.push(`${checkType} reported ${parsingErrors} parsing error(s); this framework was only partially evaluated`);
    }
    for (const checkValue of asArray(results.failed_checks)) {
      const check = asRecord(checkValue);
      const checkId = str(check.check_id);
      const checkName = str(check.check_name);
      if (!checkId || !checkName) { malformed += 1; continue; }
      totalFailed += 1;
      byCheckType[checkType] = (byCheckType[checkType] ?? 0) + 1;
      const lineRange = asArray(check.file_line_range).map(Number).filter(Number.isFinite);
      const severity = str(check.severity);
      observations.push(observation("iac_misconfiguration", `${str(check.file_path) || "unknown"}:${checkId}`, {
        checkId,
        checkName,
        checkType,
        resource: str(check.resource),
        filePath: str(check.file_path),
        ...(lineRange.length === 2 ? { lineRange } : {}),
        // checkov leaves severity null on real findings: omit, never invent.
        ...(severity ? { severity } : {}),
        ...(str(check.guideline) ? { guideline: str(check.guideline) } : {}),
        ...(str(check.short_description) ? { shortDescription: str(check.short_description) } : {}),
        ...(str(check.bc_check_id) ? { benchmarkCheckId: str(check.bc_check_id) } : {}),
      }, observations.length));
    }
  }

  observations.push(observation("iac_scan_summary", "workspace", {
    failed: totalFailed,
    parsingErrors: totalParsingErrors,
    byCheckType,
    scanner: "checkov",
  }, -1, "DERIVED"));
  return { observations, malformed, notes };
}

export const checkovDriver: ProviderDriver = {
  id: "checkov",
  capability: "iac.scan",
  executable: "checkov",
  parserVersion: "1",
  effects: ["read"],
  displayName: "checkov",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: { path: PATH_SCHEMA },
    required: ["path"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    // checkov writes its JSON report to stdout; no output file is involved.
    return {
      argv: ["-d", target, "-o", "json", "--quiet", "--compact"],
      targets: [target],
      requests: 1,
      notes: ["a failed policy check is a configuration observation, not a demonstrated exploit"],
    };
  },
  parse(stdout): ProviderParseResult {
    return parseCheckovReport(stdout);
  },
};

// ---------------------------------------------------------------------------
// spectral
// ---------------------------------------------------------------------------

const SPECTRAL_SEVERITY: Readonly<Record<number, string>> = {
  0: "error",
  1: "warn",
  2: "info",
};

/**
 * Normalizes a spectral lint result.
 *
 * spectral writes a top-level ARRAY. `severity` is an INTEGER (0 error,
 * 1 warn, 2 info) and `range.start.line` is 0-based, so a reported line is
 * offset by one to match an editor and every other finding in this codebase.
 */
export function parseSpectralReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  if (!Array.isArray(parsed.value)) {
    return { observations: [], malformed: 1, notes: ["spectral report root was not an array"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  const bySeverity: Record<string, number> = {};
  for (const findingValue of parsed.value) {
    const finding = asRecord(findingValue);
    const code = str(finding.code);
    if (!code) { malformed += 1; continue; }
    const severity = num(finding.severity) ?? 1;
    const label = SPECTRAL_SEVERITY[severity] ?? "info";
    bySeverity[label] = (bySeverity[label] ?? 0) + 1;
    const range = asRecord(finding.range);
    const start = asRecord(range.start);
    const zeroBasedLine = num(start.line);
    observations.push(observation("api_spec_finding", str(finding.source) || code, {
      code,
      message: str(finding.message),
      severity,
      severityLabel: label,
      // spectral lines are 0-based; normalize to a 1-based line number.
      ...(zeroBasedLine !== undefined ? { startLine: zeroBasedLine + 1 } : {}),
      path: asArray(finding.path).map(String),
      ...(str(finding.source) ? { source: str(finding.source) } : {}),
    }, observations.length));
  }
  observations.push(observation("api_spec_scan_summary", "workspace", {
    findings: observations.length,
    bySeverity,
    scanner: "spectral",
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const spectralDriver: ProviderDriver = {
  id: "spectral",
  capability: "api.spec-lint",
  executable: "spectral",
  parserVersion: "1",
  effects: ["read"],
  displayName: "spectral",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      spec: { type: "string", minLength: 1, maxLength: 512, description: "OpenAPI/AsyncAPI document relative to the workspace." },
      ruleset: { type: "string", minLength: 1, maxLength: 512, description: "Ruleset file relative to the workspace." },
    },
    required: ["spec", "ruleset"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    // spectral treats an unknown --ruleset value as a FILE PATH, so a preset
    // name such as `spectral:oas` fails with "Could not read ruleset". The
    // operator must supply a real ruleset file.
    const ruleset = String(args.ruleset ?? "").trim();
    if (!ruleset) throw new Error("spectral requires an operator-supplied ruleset file; a preset name is read as a path and fails.");
    const spec = resolveInsideWorkspace(context.workspaceRoot, args.spec, "spec");
    const rulesetPath = resolveInsideWorkspace(context.workspaceRoot, ruleset, "ruleset");
    return {
      argv: ["lint", spec, "-f", "json", "--ruleset", rulesetPath],
      targets: [spec],
      requests: 1,
      notes: ["a spec lint finding describes the document, not the running service"],
    };
  },
  parse(stdout): ProviderParseResult {
    return parseSpectralReport(stdout);
  },
};

// ---------------------------------------------------------------------------
// Tool requirements
// ---------------------------------------------------------------------------

/**
 * Version fingerprints anchored on each vendor's own banner:
 *   grype     -> "Application:         grype\nVersion:             0.122.1"
 *   nikto     -> "Nikto 2.6.1 (LW 2.5)"
 *   checkov   -> "3.4.6"
 *   spectral  -> "6.17.1"
 */
export const APPSEC_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  grype: {
    tool: "grype",
    executables: ["grype"],
    versionArgs: ["version"],
    versionPattern: /^Version:\s+(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "grype" },
    description: "Vulnerability matching against a vulnerability database",
    estimatedBytes: 90_000_000,
    manual: { darwin: "brew install grype", linux: "curl -sSfL https://raw.githubusercontent.com/anchore/grype/main/install.sh | sh -s -- -b /usr/local/bin" },
  },
  nikto: {
    tool: "nikto",
    executables: ["nikto", "nikto.pl"],
    versionArgs: ["-Version"],
    versionPattern: /Nikto\s+(\d+\.\d+\.\d+)/i,
    packages: { brew: "nikto" },
    description: "Web server scanner for outdated software and dangerous files",
    estimatedBytes: 5_000_000,
    manual: { darwin: "brew install nikto", linux: "Install the nikto package for the host distribution" },
  },
  checkov: {
    tool: "checkov",
    executables: ["checkov"],
    versionArgs: ["--version"],
    versionPattern: /^\s*v?(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "checkov", pipx: "checkov" },
    description: "Infrastructure-as-code policy analysis",
    estimatedBytes: 175_000_000,
    manual: { darwin: "brew install checkov", linux: "pipx install checkov" },
  },
  spectral: {
    tool: "spectral",
    executables: ["spectral"],
    versionArgs: ["--version"],
    versionPattern: /^\s*v?(\d+\.\d+\.\d+)\s*$/m,
    packages: { npm: "@stoplight/spectral-cli" },
    description: "OpenAPI and AsyncAPI specification linting",
    estimatedBytes: 45_000_000,
    manual: { darwin: "npm install -g @stoplight/spectral-cli", linux: "npm install -g @stoplight/spectral-cli" },
  },
};

export const APPSEC_DRIVERS: readonly ProviderDriver[] = [
  grypeDriver,
  niktoDriver,
  checkovDriver,
  spectralDriver,
];
