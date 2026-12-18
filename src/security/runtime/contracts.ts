import { createHash } from "node:crypto";
import path from "node:path";

export type SecurityEffect = "observe" | "read" | "authenticate" | "write" | "destructive" | "external";
export type ArtifactSensitivity = "low" | "internal" | "restricted";

export interface ArtifactManifest {
  schemaVersion: 1;
  id: string;
  kind: string;
  path: string;
  sha256: string;
  sizeBytes: number;
  contentType: string;
  createdAt: string;
  sensitivity: ArtifactSensitivity;
}

export interface Coverage {
  schemaVersion: 1;
  intended: string[];
  attempted: string[];
  completed: string[];
  skipped: string[];
  unresolved: string[];
  blindSpots: string[];
}

export interface ExecutionPlan {
  schemaVersion: 1;
  id: string;
  taskId: string;
  canonicalTaskDigest: string;
  contractHash: string;
  proposalHash: string;
  /** SHA-256 fingerprint of the exact operator-selected egress profile. */
  egressProfileFingerprint: string;
  capability: string;
  provider: { id: string; version?: string; parserVersion: string };
  executable: string;
  argv: string[];
  targetRefs: string[];
  effects: SecurityEffect[];
  budget: { requests: number; durationMs: number; dataBytes: number; concurrency: number; targets: number };
  artifactDirectory: string;
  createdAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function validateRelativePath(value: unknown, label: string, errors: string[]): void {
  if (!validString(value)) {
    errors.push(`${label} must be a non-empty relative path.`);
    return;
  }
  if (path.isAbsolute(value) || value.split(/[\\/]+/).includes("..") || value.includes("\0")) {
    errors.push(`${label} must not escape its artifact workspace.`);
  }
}

/** Deterministic SHA-256 over JSON-compatible values, independent of object key order. */
export function canonicalHash(value: unknown): string {
  const canonicalize = (item: unknown): unknown => {
    if (item === null || typeof item !== "object") {
      if (typeof item === "number" && !Number.isFinite(item)) throw new Error("Cannot hash non-finite numbers.");
      if (typeof item === "undefined" || typeof item === "function" || typeof item === "symbol" || typeof item === "bigint") {
        throw new Error("Value is not JSON-compatible.");
      }
      return item;
    }
    if (Array.isArray(item)) return item.map(canonicalize);
    const record = item as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, canonicalize(record[key])]));
  };
  return createHash("sha256").update(JSON.stringify(canonicalize(value)), "utf8").digest("hex");
}

export function validateArtifactManifest(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ["artifact must be an object."];
  if (value.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  for (const key of ["id", "kind", "contentType", "createdAt"] as const) {
    if (!validString(value[key])) errors.push(`${key} must be a non-empty string.`);
  }
  validateRelativePath(value.path, "path", errors);
  if (!validHash(value.sha256)) errors.push("sha256 must be a lowercase 64-character SHA-256 hex digest.");
  if (!Number.isSafeInteger(value.sizeBytes) || (value.sizeBytes as number) < 0) errors.push("sizeBytes must be a non-negative safe integer.");
  if (!["low", "internal", "restricted"].includes(String(value.sensitivity))) errors.push("sensitivity must be low, internal, or restricted.");
  return errors;
}

export function validateCoverage(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ["coverage must be an object."];
  if (value.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  const names = ["intended", "attempted", "completed", "skipped", "unresolved", "blindSpots"] as const;
  for (const name of names) {
    const list = value[name];
    if (!Array.isArray(list) || list.some(item => !validString(item))) {
      errors.push(`${name} must be an array of non-empty strings.`);
    }
  }
  if (errors.length) return errors;
  const intended = new Set(value.intended as string[]);
  for (const name of ["attempted", "completed", "skipped", "unresolved"] as const) {
    for (const item of value[name] as string[]) if (!intended.has(item)) errors.push(`${name} item ${JSON.stringify(item)} is not in intended.`);
  }
  const attempted = new Set(value.attempted as string[]);
  for (const item of value.completed as string[]) if (!attempted.has(item)) errors.push(`completed item ${JSON.stringify(item)} was not attempted.`);
  const terminal = new Map<string, string>();
  for (const name of ["completed", "skipped", "unresolved"] as const) {
    for (const item of value[name] as string[]) {
      const previous = terminal.get(item);
      if (previous) errors.push(`${JSON.stringify(item)} is both ${previous} and ${name}.`);
      else terminal.set(item, name);
    }
  }
  for (const name of names) {
    const list = value[name] as string[];
    if (new Set(list).size !== list.length) errors.push(`${name} must not contain duplicates.`);
  }
  return errors;
}

export function validateExecutionPlan(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) return ["execution plan must be an object."];
  if (value.schemaVersion !== 1) errors.push("schemaVersion must be 1.");
  for (const key of ["id", "taskId", "capability", "executable", "createdAt"] as const) {
    if (!validString(value[key])) errors.push(`${key} must be a non-empty string.`);
  }
  for (const key of ["canonicalTaskDigest", "contractHash", "proposalHash", "egressProfileFingerprint"] as const) {
    if (!validHash(value[key])) errors.push(`${key} must be a lowercase 64-character SHA-256 hex digest.`);
  }
  if (isRecord(value.provider)) {
    for (const key of ["id", "parserVersion"] as const) if (!validString(value.provider[key])) errors.push(`provider.${key} must be a non-empty string.`);
    if (value.provider.version !== undefined && !validString(value.provider.version)) errors.push("provider.version must be a non-empty string when provided.");
  } else errors.push("provider must be an object.");

  if (typeof value.executable === "string" && (path.isAbsolute(value.executable) || /[\\/\s\0]/.test(value.executable))) {
    errors.push("executable must be a bare executable name, not a path or command string.");
  }
  if (!Array.isArray(value.argv) || value.argv.some(arg => typeof arg !== "string" || arg.includes("\0"))) {
    errors.push("argv must be an array of NUL-free strings.");
  } else if (value.argv.some(arg => /[\r\n]/.test(arg))) {
    errors.push("argv contains unsafe argv values with line breaks.");
  }
  for (const key of ["targetRefs", "effects"] as const) {
    if (!Array.isArray(value[key]) || (value[key] as unknown[]).some(item => !validString(item))) errors.push(`${key} must be an array of non-empty strings.`);
  }
  if (Array.isArray(value.effects)) {
    const allowed = new Set<SecurityEffect>(["observe", "read", "authenticate", "write", "destructive", "external"]);
    for (const effect of value.effects) if (!allowed.has(effect as SecurityEffect)) errors.push(`effects includes unsupported value ${JSON.stringify(effect)}.`);
  }
  if (isRecord(value.budget)) {
    const max = { requests: 1_000_000, durationMs: 86_400_000, dataBytes: 10_000_000_000, concurrency: 256, targets: 100_000 };
    for (const [key, limit] of Object.entries(max)) {
      const amount = value.budget[key];
      if (!Number.isSafeInteger(amount) || (amount as number) < (key === "concurrency" ? 1 : 0) || (amount as number) > limit) {
        errors.push(`budget.${key} must be a safe integer from ${key === "concurrency" ? 1 : 0} to ${limit}.`);
      }
    }
  } else errors.push("budget must be an object.");
  validateRelativePath(value.artifactDirectory, "artifactDirectory", errors);
  return errors;
}
