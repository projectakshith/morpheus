import { observation } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import { resolveInsideWorkspace } from "./types.js";

export const SOURCE_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  semgrep: {
    tool: "semgrep",
    executables: ["semgrep"],
    versionArgs: ["--version"],
    versionPattern: /semgrep\s+(\d+\.\d+(?:\.\d+)?)/i,
    packages: { brew: "semgrep", pipx: "semgrep" },
    description: "Semgrep source-code static analysis",
    estimatedBytes: 120_000_000,
    manual: {
      darwin: "brew install semgrep, or pipx install semgrep",
      linux: "pipx install semgrep or install the Semgrep release for the host",
    },
  },
};

const RULESETS = ["auto", "p/owasp-top-ten", "p/typescript"] as const;
type SemgrepRuleSet = (typeof RULESETS)[number];

function stringArray(value: unknown, label: string, limit: number): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const values = [...new Set(value.map(item => String(item).trim()).filter(Boolean))];
  if (!values.length) throw new Error(`${label} must contain at least one path.`);
  if (values.length > limit) throw new Error(`${label} accepts at most ${limit} entries.`);
  return values;
}

export interface SemgrepFinding {
  checkId: string;
  path: string;
  line: number;
  endLine?: number;
  message: string;
  severity?: string;
  cwe?: string[];
  confidence?: string;
}

export function parseSemgrepOutput(text: string): ProviderParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { observations: [], malformed: text.trim() ? 1 : 0, notes: text.trim() ? ["Semgrep output was not valid JSON"] : [] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { observations: [], malformed: 1, notes: ["Semgrep JSON root was not an object"] };
  }
  const root = parsed as Record<string, unknown>;
  const rawResults = Array.isArray(root.results) ? root.results : [];
  const observations: NormalizedObservation[] = [];
  let malformed = 0;
  rawResults.forEach((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) { malformed += 1; return; }
    const raw = value as Record<string, unknown>;
    const extra = raw.extra && typeof raw.extra === "object" && !Array.isArray(raw.extra)
      ? raw.extra as Record<string, unknown>
      : {};
    const start = raw.start && typeof raw.start === "object" && !Array.isArray(raw.start)
      ? raw.start as Record<string, unknown>
      : {};
    const end = raw.end && typeof raw.end === "object" && !Array.isArray(raw.end)
      ? raw.end as Record<string, unknown>
      : {};
    const file = typeof raw.path === "string" ? raw.path : "";
    const line = Number(start.line);
    const checkId = typeof raw.check_id === "string" ? raw.check_id : "";
    if (!file || !checkId || !Number.isInteger(line) || line < 1) { malformed += 1; return; }
    const metadata = extra.metadata && typeof extra.metadata === "object" && !Array.isArray(extra.metadata)
      ? extra.metadata as Record<string, unknown>
      : {};
    const cwe = Array.isArray(metadata.cwe) ? metadata.cwe.map(String) : undefined;
    const finding: SemgrepFinding = {
      checkId,
      path: file,
      line,
      ...(Number.isInteger(Number(end.line)) ? { endLine: Number(end.line) } : {}),
      message: typeof extra.message === "string" ? extra.message : checkId,
      ...(typeof extra.severity === "string" ? { severity: extra.severity } : {}),
      ...(cwe?.length ? { cwe } : {}),
      ...(typeof extra.confidence === "string" ? { confidence: extra.confidence } : {}),
    };
    observations.push(observation("code_finding", `${file}:${line}`, { ...finding }, index));
  });
  const errors = Array.isArray(root.errors) ? root.errors : [];
  const notes = errors
    .map(error => error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string"
      ? String((error as Record<string, unknown>).message)
      : "Semgrep reported an unspecified scan error")
    .slice(0, 20);
  observations.push(observation("code_scan_summary", "semgrep", {
    findings: observations.length,
    errors: errors.length,
    scannedPaths: root.paths && typeof root.paths === "object" ? root.paths : {},
  }, -1, "DERIVED"));
  return { observations, malformed, notes };
}

export const semgrepDriver: ProviderDriver = {
  id: "semgrep",
  capability: "code.sast",
  executable: "semgrep",
  parserVersion: "1",
  effects: ["read"],
  displayName: "Semgrep",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      paths: { type: "array", items: { type: "string", minLength: 1, maxLength: 512 }, minItems: 1, maxItems: 64, uniqueItems: true },
      ruleSet: { type: "string", enum: [...RULESETS] },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["paths", "ruleSet"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const paths = stringArray(args.paths, "paths", 64).map(candidate => resolveInsideWorkspace(context.workspaceRoot, candidate, "path"));
    const ruleSet = String(args.ruleSet ?? "") as SemgrepRuleSet;
    if (!RULESETS.includes(ruleSet)) throw new Error(`ruleSet must be one of: ${RULESETS.join(", ")}.`);
    const argv = ["--json", "--quiet", "--config", ruleSet, ...paths];
    const timeoutMs = Number(args.timeoutMs ?? 300_000);
    argv.push("--timeout", String(Math.max(1, Math.round(timeoutMs / 1000))));
    return {
      argv,
      targets: paths,
      requests: 1,
      notes: ["Semgrep findings are candidates requiring effect-specific validation"],
    };
  },
  parse(stdout): ProviderParseResult {
    return parseSemgrepOutput(stdout);
  },
};

export const SOURCE_DRIVERS: readonly ProviderDriver[] = [semgrepDriver];
