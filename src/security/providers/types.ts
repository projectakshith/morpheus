import path from "node:path";
import type { Engagement } from "../../core/engagement";
import type { ToolParameterSchema } from "../../core/types";
import type { SecurityEffect } from "../runtime/contracts";
import type { ProviderEgressSupport } from "../runtime/egressDispatch";
import type { EgressDispatch } from "../runtime/egressDispatch";

export type ObservationConfidence = "OBSERVED" | "DERIVED";

export interface NormalizedObservation {
  kind: string;
  confidence: ObservationConfidence;
  /** Stable identity used for deduplication and evidence cross-referencing. */
  key: string;
  target: string;
  attributes: Record<string, unknown>;
  /** Index of the provider record this came from; -1 for synthesized records. */
  recordIndex: number;
}

export interface ProviderInvocation {
  argv: string[];
  stdin?: string;
  /** Logical targets used for coverage accounting. */
  targets: string[];
  /** Upper bound of network requests or file operations this invocation may consume. */
  requests: number;
  notes: string[];
  /** Directory the provider writes derived output into, when it is not stdout. */
  outputDirectory?: string;
  /** True when the provider produces output on disk rather than on stdout. */
  writesFiles?: boolean;
}

export interface ProviderParseResult {
  observations: NormalizedObservation[];
  malformed: number;
  notes: string[];
}

export interface DriverBuildContext {
  /** Absolute workspace root; local-file providers must stay inside it. */
  workspaceRoot: string;
  /** Absolute directory allowed to hold operator-supplied wordlists. */
  wordlistRoot?: string;
  /** Absolute directory this invocation may write derived output into. */
  outputRoot?: string;
  /** Directory holding the operator-supplied target artifact, when applicable. */
  artifactRoot?: string;
  /**
   * The route this invocation was authorized to use, when an egress profile is
   * bound. A provider that carries traffic must append `dispatch.proxyArgv` to
   * its argv rather than composing a proxy flag from its own arguments.
   */
  egress?: EgressDispatch;
}

/**
 * A provider implemented in-process instead of by spawning a binary.
 *
 * Verification must work on a host where the scanner that produced the lead is
 * not installed, so a native provider declares no executable and the runtime
 * skips readiness resolution entirely. Every other guarantee — scope, budgets,
 * evidence, coverage — still applies because the runtime owns them.
 */
export interface NativeProviderRun {
  run(input: NativeRunInput): Promise<ProviderParseResult>;
}

export interface NativeRunInput {
  args: Record<string, unknown>;
  /** The armed engagement, used for per-request authorization. */
  engagement: Engagement;
  outputDirectory: string;
  /**
   * Absolute workspace root for local-file native providers. Paths supplied
   * by the model are resolved inside it (see resolveInsideWorkspace).
   */
  workspaceRoot?: string;
  /**
   * Hostname resolver supplied by the runtime, so a native provider reuses the
   * same resolution path (and its guards) as every other capability instead of
   * opening its own.
   */
  resolveHost?: (host: string) => Promise<string[]>;
  signal?: AbortSignal;
  /**
   * The bound egress transport, when a route is configured. A native provider
   * that makes requests must use it instead of global fetch, so the request
   * travels the authorized route and a route failure raises EGRESS_* rather
   * than silently using the host's direct network path.
   */
  egress?: NativeEgressTransport;
}

export interface NativeEgressRequest {
  url: string;
  method: string;
  timeoutMs: number;
  maxBodyBytes: number;
  signal?: AbortSignal;
  /** Optional request body (POST probes). Bound and capped by the transport. */
  body?: string;
  /** Optional extra request headers. Values are never persisted by providers. */
  headers?: Record<string, string>;
}

export interface NativeEgressResponse {
  status: number;
  /** Retained body, already cut at maxBodyBytes by the transport. */
  text: string;
  bodySha256: string;
  bodyLength: number;
  truncated: boolean;
  headers: Record<string, string>;
}

/**
 * A route-bound request function. The transport owns routing, remote DNS,
 * streaming caps and fail-closed behavior; the provider only reads the result.
 */
export interface NativeEgressTransport {
  request(input: NativeEgressRequest): Promise<NativeEgressResponse>;
}

/**
 * A provider driver declares everything the runtime needs and nothing else.
 * It never spawns, never authorizes, and never writes evidence: those stay in
 * the executor so every capability inherits identical guarantees.
 */
export interface ProviderDriver {
  id: string;
  capability: string;
  executable: string;
  parserVersion: string;
  effects: readonly SecurityEffect[];
  displayName: string;
  /** Closed JSON Schema for the model-facing arguments. */
  schema: ToolParameterSchema;
  /** True when the operator supplies a local package instead of a network target. */
  localArtifact?: boolean;
  /** True when the provider is entirely offline and has no target host. */
  localOnly?: boolean;
  /** Present when the provider runs in-process and needs no binary. */
  native?: NativeProviderRun;
  /**
   * How this provider can be routed, declared from its own captured
   * documentation. Absent means the provider offers no proxy transport, which
   * makes it unavailable under a proxy-required profile instead of silently
   * running direct.
   */
  egress?: ProviderEgressSupport;
  build(args: Record<string, unknown>, context: DriverBuildContext): ProviderInvocation;
  /**
   * Normalises provider output. May be async: a provider that writes a tree to
   * disk instead of stdout (jadx, apktool) needs to read its own output.
   */
  parse(stdout: string, context?: ParseContext): ProviderParseResult | Promise<ProviderParseResult>;
  /** Maximum provider work units a single invocation may consume. */
  requestCeiling(args: Record<string, unknown>): number;
}

export interface ParseContext {
  /** Absolute path of a directory the provider populated. */
  outputDirectory?: string;
  /** Absolute path of the operator-supplied input artifact. */
  artifactPath?: string;
  /** Reads a file produced by the provider, bounded by the caller. */
  readFile?: (absolutePath: string, maxBytes: number) => Promise<string | null>;
  /** Lists provider output files, relative to the output directory. */
  listFiles?: (absoluteDirectory: string) => Promise<string[]>;
}

export function observation(
  kind: string,
  target: string,
  attributes: Record<string, unknown>,
  recordIndex: number,
  confidence: ObservationConfidence = "OBSERVED",
): NormalizedObservation {
  return { kind, confidence, key: `${kind}:${target}:${JSON.stringify(attributes)}`, target, attributes, recordIndex };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
  if (typeof value === "string" && value) return [value];
  return [];
}

/** Rejects any supplied path that would escape the workspace. */
export function resolveInsideWorkspace(root: string, candidate: unknown, label: string): string {
  const raw = String(candidate ?? "").trim();
  if (!raw) throw new Error(`${label} is required.`);
  if (raw.includes("\0")) throw new Error(`${label} contains a NUL byte.`);
  const absolute = path.resolve(root, raw);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${label} must be inside the engagement workspace.`);
  }
  return absolute;
}
