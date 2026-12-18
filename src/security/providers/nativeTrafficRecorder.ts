import fs from "node:fs/promises";
import path from "node:path";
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
 * Native traffic recorder.
 *
 * Fetches each URL (following redirects hop-by-hop, scope-checking every
 * hop host before the request) and writes one snapshot file per URL chain
 * into the invocation output directory: request method/URL, response
 * status, sanitized response headers, body SHA-256, and the retained body.
 * The executor collects these as derived artifacts with their own hashes,
 * so a finding can bind to the exact captured exchange instead of a
 * paraphrase. Sensitive header values (authorization, cookie, set-cookie,
 * api-key headers) are redacted by name in snapshots — replayable proof
 * does not need live credentials.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const MAX_REDIRECTS_CEILING = 10;
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "proxy-authorization",
]);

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

function urlsFrom(args: Record<string, unknown>): URL[] {
  const raw = stringArrayArg(args, "urls");
  if (raw.length === 0) throw new Error("urls is required (1-10 absolute http:// or https:// URLs).");
  if (raw.length > 10) throw new Error("urls accepts at most 10 URLs per invocation.");
  return raw.map((value, i) => parseUrl(value, `urls[${i}]`));
}

function maxRedirectsFrom(args: Record<string, unknown>): number {
  if (args.followRedirects === false) return 0;
  return Math.min(
    MAX_REDIRECTS_CEILING,
    Math.max(0, Math.floor(Number(args.maxRedirects ?? DEFAULT_MAX_REDIRECTS) || 0)),
  );
}

/** Redacts sensitive header values, keeps names and bounded benign values. */
export function sanitizeHeaders(headers: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    clean[lower] = SENSITIVE_HEADERS.has(lower) ? "<redacted>" : String(value).slice(0, 512);
  }
  return clean;
}

interface HopResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  bodySha256: string;
  bodyLength: number;
  truncated: boolean;
}

/** Fetches one hop under per-request authorization; bound route wins. */
async function fetchHop(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<HopResponse> {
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
    return {
      status: routed.status,
      headers: sanitizeHeaders(routed.headers),
      text: routed.text,
      bodySha256: routed.bodySha256,
      bodyLength: routed.bodyLength,
      truncated: routed.truncated,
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
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => { headers[name] = value; });
    return {
      status: response.status,
      headers: sanitizeHeaders(headers),
      text: truncated ? raw.slice(0, maxBytes) : raw,
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      bodyLength: raw.length,
      truncated,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export interface TrafficHop {
  request: { method: string; url: string };
  response: {
    status: number;
    headers: Record<string, string>;
    bodySha256: string;
    bodyLength: number;
    truncated: boolean;
    body: string;
  };
}

export const trafficRecorderDriver: ProviderDriver = {
  id: "native-traffic-record",
  capability: "web.traffic-record",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native traffic recorder",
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
        description: "Absolute URLs to fetch and snapshot (each hop is scope-checked before the request).",
      },
      followRedirects: {
        type: "boolean",
        description: "Follow redirects hop-by-hop, recording every hop (default true).",
      },
      maxRedirects: { type: "integer", minimum: 0, maximum: MAX_REDIRECTS_CEILING },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["urls"],
  },
  requestCeiling(args) {
    const count = Math.min(10, Math.max(1, stringArrayArg(args, "urls").length));
    return count * (maxRedirectsFrom(args) + 1);
  },
  build(args): ProviderInvocation {
    const urls = urlsFrom(args);
    const maxRedirects = maxRedirectsFrom(args);
    return {
      argv: [],
      targets: urls.map(url => url.toString()),
      requests: urls.length * (maxRedirects + 1),
      notes: ["one snapshot JSON per URL chain written to derived output; sensitive header values redacted"],
      writesFiles: true,
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, outputDirectory, signal, egress }): Promise<ProviderParseResult> {
      const urls = urlsFrom(args);
      const maxRedirects = maxRedirectsFrom(args);
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      await fs.mkdir(outputDirectory, { recursive: true });
      const observations: NormalizedObservation[] = [];
      const notes: string[] = [];

      for (const [index, startUrl] of urls.entries()) {
        const hops: TrafficHop[] = [];
        let current = startUrl;
        let chainTruncated = false;

        for (let hop = 0; hop <= maxRedirects; hop++) {
          const response = await fetchHop(current, engagement, timeoutMs, maxBytes, signal, egress);
          hops.push({
            request: { method: "GET", url: current.toString() },
            response: {
              status: response.status,
              headers: response.headers,
              bodySha256: response.bodySha256,
              bodyLength: response.bodyLength,
              truncated: response.truncated,
              body: response.text,
            },
          });

          const location = response.headers.location;
          const isRedirect = response.status >= 300 && response.status < 400 && !!location;
          if (!isRedirect) break;
          if (hop === maxRedirects) {
            chainTruncated = true;
            break;
          }
          current = new URL(location, current);
        }

        const artifactFile = `traffic-${index}.json`;
        const snapshot = {
          initialUrl: startUrl.toString(),
          recordedAt: new Date().toISOString(),
          chainTruncated,
          hops,
        };
        await fs.writeFile(
          path.join(outputDirectory, artifactFile),
          `${JSON.stringify(snapshot, null, 2)}\n`,
          "utf8",
        );

        const final = hops[hops.length - 1];
        observations.push(observation("traffic_snapshot", startUrl.toString(), {
          finalUrl: final?.request.url ?? startUrl.toString(),
          status: final?.response.status ?? null,
          hopCount: hops.length,
          redirectChain: hops.map(h => h.request.url),
          responseSha256: final?.response.bodySha256 ?? null,
          bodyLength: final?.response.bodyLength ?? 0,
          truncated: hops.some(h => h.response.truncated) || chainTruncated,
          artifactFile,
        }, index));

        if (chainTruncated) notes.push(`${startUrl.toString()} redirect chain exceeded ${maxRedirects} hops; snapshot ends mid-chain`);
      }

      notes.push("snapshot files are collected by the executor as hashed derived artifacts; sensitive header values are redacted in snapshots");
      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const TRAFFIC_RECORD_REQUIREMENT: ToolRequirement = {
  tool: "native-traffic-record",
  executables: [],
  versionArgs: [],
  description: "In-process traffic recorder with snapshot artifacts; ships with the harness",
};
