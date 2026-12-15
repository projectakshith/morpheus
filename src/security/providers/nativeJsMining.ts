import { createHash } from "node:crypto";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  DriverBuildContext,
  NativeEgressTransport,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native JavaScript bundle mining.
 *
 * Bundles routinely ship what the UI never links: hidden API routes,
 * parameter names, source-map references, and occasionally hard-coded key
 * material. This provider fetches each bundle under the engagement's own
 * authorization (per-request scope check, bound egress route when present)
 * and reduces it in-process to bounded, deduplicated facts:
 *
 *   endpoints          path (+query) literals found in string constants
 *   queryParams        parameter names appearing on those endpoints
 *   sourceMaps         `sourceMappingURL` references
 *   secretCandidates   kind + SHA-256 fingerprint + length only — the raw
 *                      candidate value is never persisted (same rule as the
 *                      native JWT verifier)
 *
 * Static-asset references (.js/.css/.png/…) are filtered out of endpoints
 * because a bundle listing its own siblings is not attack surface.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;
const MAX_ENDPOINTS = 500;
const STATIC_EXT = /\.(?:js|mjs|cjs|css|map|png|jpe?g|gif|svg|ico|woff2?|ttf|eot|webp|avif)(?:[?#]|$)/i;

export interface SecretCandidate {
  kind: string;
  valueFingerprint: string;
  valueLength: number;
}

function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

function stringArrayArg(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return value.map(item => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

function parseUrl(value: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid absolute http:// or https:// URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} only allows http:// and https:// URLs.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials; use a header instead.`);
  }
  return parsed;
}

/**
 * Extracts endpoint paths from string literals in JS source: absolute URLs
 * are reduced to path+query, root-relative paths are kept, template-literal
 * prefixes ("/api/users/" + id) survive as their literal part.
 */
export function extractJsEndpoints(text: string): string[] {
  const found = new Set<string>();
  const literal = /(["'`])((?:https?:\/\/|\/)[^\s"'`<>\\]{1,300})\1/g;
  let match: RegExpExecArray | null;
  while ((match = literal.exec(text)) !== null) {
    let candidate = match[2];
    if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
      try {
        const url = new URL(candidate);
        candidate = `${url.pathname}${url.search}`;
      } catch {
        continue;
      }
    }
    candidate = candidate.split("#")[0];
    if (!candidate || candidate === "/") continue;
    if (STATIC_EXT.test(candidate)) continue;
    // A lone "//" or "/." fragment is protocol-relative noise, not a route.
    if (!/^\/[A-Za-z0-9]/.test(candidate)) continue;
    found.add(candidate);
    if (found.size >= MAX_ENDPOINTS) break;
  }
  return [...found];
}

/** Query-parameter names across the mined endpoints, sorted. */
export function extractQueryParams(endpoints: readonly string[]): string[] {
  const names = new Set<string>();
  for (const endpoint of endpoints) {
    const query = endpoint.split("?")[1];
    if (!query) continue;
    for (const pair of query.split("&")) {
      const name = pair.split("=")[0];
      if (name) names.add(name);
    }
  }
  return [...names].sort();
}

/** `//# sourceMappingURL=…` references (original sources may be reachable). */
export function extractSourceMaps(text: string): string[] {
  const found = new Set<string>();
  const pattern = /\/\/[#@]\s*sourceMappingURL=([^\s]+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found.add(match[1]);
    if (found.size >= 20) break;
  }
  return [...found];
}

const SECRET_RULES: readonly { kind: string; pattern: RegExp; group: number }[] = [
  { kind: "aws-access-key-id", pattern: /\b(AKIA[0-9A-Z]{16})\b/g, group: 1 },
  { kind: "github-token", pattern: /\b((?:gh[pousr]|github_pat)_[A-Za-z0-9_]{20,})\b/g, group: 1 },
  { kind: "private-key-marker", pattern: /(-----BEGIN [A-Z ]*PRIVATE KEY-----)/g, group: 1 },
  {
    kind: "assigned-secret",
    pattern: /(?:api[_-]?key|apikey|secret|client[_-]?secret|token|password|passwd)\s*[:=]\s*["']([^"']{8,128})["']/gi,
    group: 1,
  },
];

/**
 * Hard-coded credential candidates, fingerprinted. Values are hashed and
 * never returned, mirroring the JWT verifier's persistence rule.
 */
export function extractSecretCandidates(text: string): SecretCandidate[] {
  const found = new Map<string, SecretCandidate>();
  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.pattern.exec(text)) !== null) {
      const value = match[rule.group];
      if (!value) continue;
      const fp = fingerprint(value);
      const key = `${rule.kind}:${fp}`;
      if (!found.has(key)) {
        found.set(key, { kind: rule.kind, valueFingerprint: fp, valueLength: value.length });
      }
      if (found.size >= 50) return [...found.values()];
    }
  }
  return [...found.values()];
}

interface FetchedBundle {
  status: number;
  text: string;
  bodySha256: string;
  bodyLength: number;
  truncated: boolean;
  contentType?: string;
}

/** Fetches one bundle under per-request authorization; bound route wins. */
async function fetchBundle(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<FetchedBundle> {
  const decision = checkTarget(engagement, url.toString(), "GET");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }

  if (egress) {
    const routed = await egress.request({
      url: url.toString(),
      method: "GET",
      timeoutMs,
      maxBodyBytes: maxBytes,
      ...(signal ? { signal } : {}),
    });
    const contentType = routed.headers["content-type"];
    return {
      status: routed.status,
      text: routed.text,
      bodySha256: routed.bodySha256,
      bodyLength: routed.bodyLength,
      truncated: routed.truncated,
      ...(contentType ? { contentType } : {}),
    };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { Accept: "*/*" },
    });
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    return {
      status: response.status,
      text: truncated ? raw.slice(0, maxBytes) : raw,
      bodySha256: fingerprint(raw),
      bodyLength: raw.length,
      truncated,
      ...(response.headers.get("content-type") ? { contentType: response.headers.get("content-type")! } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function urlsFrom(args: Record<string, unknown>): URL[] {
  const raw = stringArrayArg(args, "urls");
  if (raw.length === 0) throw new Error("urls is required (1-10 absolute http:// or https:// URLs).");
  if (raw.length > 10) throw new Error("urls accepts at most 10 URLs per invocation.");
  return raw.map((value, i) => parseUrl(value, `urls[${i}]`));
}

export const jsMiningDriver: ProviderDriver = {
  id: "native-js-mining",
  capability: "web.js-mining",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native JS bundle miner",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      urls: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 2048 },
        minItems: 1,
        maxItems: 10,
        uniqueItems: true,
        description: "Absolute URLs of JS bundles to fetch and mine (each is scope-checked before the request).",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["urls"],
  },
  requestCeiling(args) {
    return Math.min(10, Math.max(1, stringArrayArg(args, "urls").length));
  },
  build(args): ProviderInvocation {
    const urls = urlsFrom(args);
    return {
      argv: [],
      targets: urls.map(url => url.toString()),
      requests: urls.length,
      notes: ["in-process mining; bundles are fetched under engagement scope and reduced to bounded facts"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const urls = urlsFrom(args);
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      const observations: NormalizedObservation[] = [];
      const notes: string[] = [];

      for (const [index, url] of urls.entries()) {
        const bundle = await fetchBundle(url, engagement, timeoutMs, maxBytes, signal, egress);
        const endpoints = extractJsEndpoints(bundle.text);
        const sourceMaps = extractSourceMaps(bundle.text);
        const secretCandidates = extractSecretCandidates(bundle.text);
        observations.push(observation("js_bundle", url.toString(), {
          status: bundle.status,
          bodySha256: bundle.bodySha256,
          bodyLength: bundle.bodyLength,
          truncated: bundle.truncated,
          ...(bundle.contentType ? { contentType: bundle.contentType } : {}),
          endpoints,
          endpointCount: endpoints.length,
          queryParams: extractQueryParams(endpoints),
          sourceMaps,
          secretCandidates,
        }, index));
        if (bundle.truncated) {
          notes.push(`${url.toString()} truncated at ${maxBytes} bytes; mining covers the retained prefix`);
        }
      }

      notes.push("secret candidates are reported as kind + SHA-256 fingerprint only; raw values are never persisted");
      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const JS_MINING_REQUIREMENT: ToolRequirement = {
  tool: "native-js-mining",
  executables: [],
  versionArgs: [],
  description: "In-process JS bundle miner; ships with the harness",
};
