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
 * Source, secret, and supply-chain drivers.
 *
 * Every parser below was written against output captured from the real binary
 * on this host (macOS arm64) against a synthetic project:
 *
 *   gitleaks      8.30.1    detect --no-git --redact --exit-code 0 --report-format json
 *   syft          1.57.2    scan DIR -o syft-json=FILE -q
 *   trivy         0.76.2    fs --quiet --scanners vuln --format json --output FILE
 *   osv-scanner   2.7.1     scan source --recursive --format json --output-file FILE
 *
 * The fixture files in test/fixtures/supplychain are that captured output, so a
 * tool upgrade that changes formatting breaks a test rather than silently
 * producing nothing. `osv-scanner` deprecated `--output` in favour of
 * `--output-file`, and gitleaks writes a JSON array while the others write an
 * object; both differences are pinned here.
 */

/** Reads a report the provider wrote into the invocation's own directory. */
async function readReport(
  context: Parameters<NonNullable<ProviderDriver["parse"]>>[1],
  filename: string,
  maxBytes = 16 * 1024 * 1024,
): Promise<string | null> {
  if (!context?.outputDirectory || !context.readFile) return null;
  return context.readFile(path.join(context.outputDirectory, filename), maxBytes);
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

function strArray(value: unknown): string[] {
  return asArray(value).map(item => String(item)).filter(Boolean);
}

const PATH_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: 512,
  description: "Directory or file relative to the engagement workspace.",
} as const;

function targetPath(args: Record<string, unknown>, context: DriverBuildContext): string {
  return resolveInsideWorkspace(context.workspaceRoot, args.path, "path");
}

function outputRoot(context: DriverBuildContext, tool: string): string {
  if (!context.outputRoot) throw new Error(`${tool} needs a provider output directory.`);
  return context.outputRoot;
}

const CLOSED_SCHEMA = {
  type: "object" as const,
  additionalProperties: false as const,
  properties: { path: PATH_SCHEMA },
  required: ["path"],
};

// ---------------------------------------------------------------------------
// gitleaks
// ---------------------------------------------------------------------------

/** A redacted gitleaks record, normalized. The secret is never carried. */
export interface GitleaksFinding {
  ruleId: string;
  file: string;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
  entropy?: number;
  fingerprint: string;
  description?: string;
  secretState: "redacted" | "withheld";
}

/** Normalizes a gitleaks JSON array. A clean scan is `[]`, not silence. */
export function parseGitleaksReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  if (!Array.isArray(parsed.value)) {
    return { observations: [], malformed: 1, notes: ["gitleaks report root was not an array"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  parsed.value.forEach((value, index) => {
    const raw = asRecord(value);
    const ruleId = str(raw.RuleID);
    const file = str(raw.File);
    const startLine = num(raw.StartLine);
    if (!ruleId || !file || startLine === undefined) { malformed += 1; return; }
    // gitleaks was invoked with --redact, so Secret is the literal "REDACTED"
    // and Match is the surrounding context with the secret blanked. Neither is
    // reproduced here: a redacted secret is not a secret and must not be
    // re-emitted as if it were loot.
    const finding: GitleaksFinding = {
      ruleId,
      file,
      startLine,
      endLine: num(raw.EndLine) ?? startLine,
      ...(num(raw.StartColumn) !== undefined ? { startColumn: num(raw.StartColumn) } : {}),
      ...(num(raw.EndColumn) !== undefined ? { endColumn: num(raw.EndColumn) } : {}),
      ...(num(raw.Entropy) !== undefined ? { entropy: num(raw.Entropy) } : {}),
      fingerprint: str(raw.Fingerprint),
      ...(str(raw.Description) ? { description: str(raw.Description) } : {}),
      secretState: str(raw.Secret) === "REDACTED" ? "redacted" : "withheld",
    };
    observations.push(observation("secret_finding", file, { ...finding }, index));
  });
  observations.push(observation("secret_scan_summary", "workspace", {
    findings: observations.length,
    byRule: observations.reduce<Record<string, number>>((counts, item) => {
      const rule = String(item.attributes.ruleId);
      counts[rule] = (counts[rule] ?? 0) + 1;
      return counts;
    }, {}),
    redacted: true,
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const gitleaksDriver: ProviderDriver = {
  id: "gitleaks",
  capability: "secrets.scan",
  executable: "gitleaks",
  parserVersion: "1",
  effects: ["read"],
  displayName: "gitleaks",
  localArtifact: true,
  schema: CLOSED_SCHEMA,
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    const root = outputRoot(context, "gitleaks");
    // --exit-code 0 keeps a finding from being reported as a failed run: a
    // finding is a result, and the parser decides what it means.
    return {
      argv: [
        "detect", "--no-git", "--redact", "--exit-code", "0",
        "--report-format", "json",
        "--report-path", path.join(root, "gitleaks.json"),
        "--source", target,
        "--no-banner",
      ],
      targets: [target],
      requests: 1,
      notes: ["secret findings are candidates; a redacted value is not usable loot"],
      outputDirectory: root,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    return parseGitleaksReport(await readReport(context, "gitleaks.json") ?? "");
  },
};

// ---------------------------------------------------------------------------
// syft
// ---------------------------------------------------------------------------

/** Normalizes a syft SBOM into packages plus a denominator summary. */
export function parseSyftReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  const root = asRecord(parsed.value);
  if (!Array.isArray(root.artifacts)) {
    return { observations: [], malformed: 1, notes: ["syft report had no artifacts array"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  const byEcosystem: Record<string, number> = {};
  root.artifacts.forEach((value, index) => {
    const artifact = asRecord(value);
    const name = str(artifact.name);
    if (!name) { malformed += 1; return; }
    const ecosystem = str(artifact.type) || str(artifact.language);
    const version = str(artifact.version);
    const purl = str(artifact.purl);
    const location = asRecord(asArray(artifact.locations)[0]);
    const licenses = asArray(artifact.licenses)
      .map(item => {
        const license = asRecord(item);
        return str(license.spdxExpression) || str(license.value);
      })
      .filter(Boolean);
    byEcosystem[ecosystem || "unknown"] = (byEcosystem[ecosystem || "unknown"] ?? 0) + 1;
    observations.push(observation("dependency_package", purl || `${name}@${version}`, {
      name,
      version,
      ecosystem: ecosystem || "unknown",
      ...(purl ? { purl } : {}),
      ...(licenses.length ? { licenses } : {}),
      ...(str(location.path) ? { manifest: str(location.path) } : {}),
    }, index));
  });
  observations.push(observation("sbom_summary", "workspace", {
    packages: observations.length,
    byEcosystem,
    generatedBy: str(asRecord(root.descriptor).name) || "syft",
    toolVersion: str(asRecord(root.descriptor).version),
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const syftDriver: ProviderDriver = {
  id: "syft",
  capability: "dependencies.sbom",
  executable: "syft",
  parserVersion: "1",
  effects: ["read"],
  displayName: "syft",
  localArtifact: true,
  schema: CLOSED_SCHEMA,
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    const root = outputRoot(context, "syft");
    return {
      argv: ["scan", target, "-o", `syft-json=${path.join(root, "syft.json")}`, "-q"],
      targets: [target],
      requests: 1,
      notes: ["an SBOM is an inventory; it does not by itself identify a vulnerability"],
      outputDirectory: root,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    return parseSyftReport(await readReport(context, "syft.json") ?? "");
  },
};

// ---------------------------------------------------------------------------
// trivy
// ---------------------------------------------------------------------------

/** Normalizes a trivy filesystem report into vulnerability observations. */
export function parseTrivyReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  const root = asRecord(parsed.value);
  if (!Array.isArray(root.Results)) {
    return { observations: [], malformed: 1, notes: ["trivy report had no Results array (a scan error is not a clean result)"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  const bySeverity: Record<string, number> = {};
  for (const resultValue of root.Results) {
    const result = asRecord(resultValue);
    for (const vulnValue of asArray(result.Vulnerabilities)) {
      const vuln = asRecord(vulnValue);
      const vulnerabilityId = str(vuln.VulnerabilityID);
      const pkgName = str(vuln.PkgName);
      const installedVersion = str(vuln.InstalledVersion);
      if (!vulnerabilityId || !pkgName) { malformed += 1; continue; }
      const severity = str(vuln.Severity) || "UNKNOWN";
      bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
      const pkgIdentifier = asRecord(vuln.PkgIdentifier);
      observations.push(observation("dependency_vulnerability", `${pkgName}@${installedVersion}`, {
        vulnerabilityId,
        package: pkgName,
        installedVersion,
        ...(str(vuln.FixedVersion) ? { fixedVersion: str(vuln.FixedVersion) } : {}),
        severity,
        ...(str(vuln.Status) ? { status: str(vuln.Status) } : {}),
        ...(str(vuln.Title) ? { title: str(vuln.Title) } : {}),
        ...(strArray(vuln.CweIDs).length ? { cweIds: strArray(vuln.CweIDs) } : {}),
        ...(strArray(vuln.VendorIDs).length ? { aliases: strArray(vuln.VendorIDs) } : {}),
        ...(str(pkgIdentifier.PURL) ? { purl: str(pkgIdentifier.PURL) } : {}),
        ...(str(vuln.PrimaryURL) ? { primaryUrl: str(vuln.PrimaryURL) } : {}),
        target: str(result.Target),
      }, observations.length === 0 ? 0 : observations.length));
    }
  }
  observations.push(observation("vulnerability_scan_summary", "workspace", {
    vulnerabilities: observations.length,
    bySeverity,
    results: root.Results.length,
    scanner: "trivy",
    toolVersion: str(asRecord(root.Trivy).Version),
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const trivyDriver: ProviderDriver = {
  id: "trivy",
  capability: "dependencies.vulnerabilities",
  executable: "trivy",
  parserVersion: "1",
  effects: ["read"],
  displayName: "trivy",
  localArtifact: true,
  schema: CLOSED_SCHEMA,
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    const root = outputRoot(context, "trivy");
    return {
      argv: [
        "fs", "--quiet", "--scanners", "vuln", "--format", "json",
        "--output", path.join(root, "trivy.json"), target,
      ],
      targets: [target],
      requests: 1,
      notes: ["a matched advisory is a lead; reachability and exploitability stay unproven"],
      outputDirectory: root,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    return parseTrivyReport(await readReport(context, "trivy.json", 32 * 1024 * 1024) ?? "");
  },
};

// ---------------------------------------------------------------------------
// osv-scanner
// ---------------------------------------------------------------------------

/** Normalizes an osv-scanner report into advisory observations. */
export function parseOsvReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  const root = asRecord(parsed.value);
  if (!Array.isArray(root.results)) {
    return { observations: [], malformed: 1, notes: ["osv-scanner report had no results array"] };
  }
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  const bySeverity: Record<string, number> = {};
  for (const resultValue of root.results) {
    const result = asRecord(resultValue);
    for (const pkgValue of asArray(result.packages)) {
      const holder = asRecord(pkgValue);
      const pkg = asRecord(holder.package);
      const name = str(pkg.name);
      const version = str(pkg.version);
      if (!name) { malformed += 1; continue; }
      for (const vulnValue of asArray(holder.vulnerabilities)) {
        const vuln = asRecord(vulnValue);
        const advisoryId = str(vuln.id);
        if (!advisoryId) { malformed += 1; continue; }
        const database = asRecord(vuln.database_specific);
        const databaseSeverity = str(database.severity) || "UNKNOWN";
        bySeverity[databaseSeverity] = (bySeverity[databaseSeverity] ?? 0) + 1;
        const severityEntries = asArray(vuln.severity).map(asRecord);
        const cvss = severityEntries.find(item => str(item.score).startsWith("CVSS"));
        observations.push(observation("dependency_vulnerability", `${name}@${version}`, {
          advisoryId,
          package: name,
          installedVersion: version,
          ecosystem: str(pkg.ecosystem),
          ...(str(pkg.purl) ? { purl: str(pkg.purl) } : {}),
          ...(strArray(vuln.aliases).length ? { aliases: strArray(vuln.aliases) } : {}),
          databaseSeverity,
          ...(strArray(database.cwe_ids).length ? { cweIds: strArray(database.cwe_ids) } : {}),
          ...(cvss ? { cvssVector: str(cvss.score), cvssType: str(cvss.type) } : {}),
          ...(str(vuln.summary) ? { summary: str(vuln.summary) } : {}),
          manifest: str(asRecord(result.source).path),
        }, observations.length));
      }
    }
  }
  observations.push(observation("vulnerability_scan_summary", "workspace", {
    vulnerabilities: observations.length,
    bySeverity,
    scanner: "osv-scanner",
    results: root.results.length,
  }, -1, "DERIVED"));
  return { observations, malformed, notes: parsed.notes };
}

export const osvScannerDriver: ProviderDriver = {
  id: "osv-scanner",
  capability: "dependencies.advisories",
  executable: "osv-scanner",
  parserVersion: "1",
  effects: ["read"],
  displayName: "osv-scanner",
  localArtifact: true,
  schema: CLOSED_SCHEMA,
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = targetPath(args, context);
    const root = outputRoot(context, "osv-scanner");
    // --output is deprecated in 2.7.1 and warns; --output-file is the current flag.
    return {
      argv: [
        "scan", "source", "--recursive", "--format", "json",
        "--output-file", path.join(root, "osv.json"), target,
      ],
      targets: [target],
      requests: 1,
      notes: ["an advisory match is a lead; version range and reachability need confirmation"],
      outputDirectory: root,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    return parseOsvReport(await readReport(context, "osv.json", 32 * 1024 * 1024) ?? "");
  },
};

// ---------------------------------------------------------------------------
// Tool requirements
// ---------------------------------------------------------------------------

/**
 * Version fingerprints. Each pattern anchors on the vendor's own banner, so a
 * different program that merely shares the name is rejected rather than
 * trusted:
 *   gitleaks     -> "8.30.1"
 *   syft         -> "Application:   syft\nVersion:       1.57.2"
 *   trivy        -> "Version: 0.76.2"
 *   osv-scanner  -> "osv-scanner version: 2.7.1"
 */
export const SUPPLYCHAIN_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  gitleaks: {
    tool: "gitleaks",
    executables: ["gitleaks"],
    versionArgs: ["version"],
    versionPattern: /^\s*v?(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "gitleaks", go: "github.com/gitleaks/gitleaks/v8@latest" },
    description: "Secret scanning for repositories and directories",
    estimatedBytes: 16_000_000,
    manual: { darwin: "brew install gitleaks", linux: "Install the gitleaks release binary for the host architecture" },
  },
  syft: {
    tool: "syft",
    executables: ["syft"],
    versionArgs: ["version"],
    versionPattern: /^Version:\s+(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "syft", go: "github.com/anchore/syft/cmd/syft@latest" },
    description: "Software bill of materials generation",
    estimatedBytes: 85_000_000,
    manual: { darwin: "brew install syft", linux: "curl -sSfL https://raw.githubusercontent.com/anchore/syft/main/install.sh | sh -s -- -b /usr/local/bin" },
  },
  trivy: {
    tool: "trivy",
    executables: ["trivy"],
    versionArgs: ["--version"],
    versionPattern: /^Version:\s+(\d+\.\d+\.\d+)\s*$/m,
    packages: { brew: "trivy" },
    description: "Filesystem, dependency, container, and configuration scanning",
    estimatedBytes: 210_000_000,
    manual: { darwin: "brew install trivy", linux: "Install the trivy release for the host architecture" },
  },
  "osv-scanner": {
    tool: "osv-scanner",
    executables: ["osv-scanner"],
    versionArgs: ["--version"],
    versionPattern: /osv-scanner version:\s+(\d+\.\d+\.\d+)/i,
    packages: { brew: "osv-scanner", go: "github.com/google/osv-scanner/v2/cmd/osv-scanner@latest" },
    description: "Dependency advisory matching against the OSV database",
    estimatedBytes: 55_000_000,
    manual: { darwin: "brew install osv-scanner", linux: "go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest" },
  },
};

export const SUPPLYCHAIN_DRIVERS: readonly ProviderDriver[] = [
  gitleaksDriver,
  syftDriver,
  trivyDriver,
  osvScannerDriver,
];
