import { createHash } from "node:crypto";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  NativeEgressTransport,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import { extractJsEndpoints, extractQueryParams } from "./nativeJsMining.js";

/**
 * Native web parameter miner.
 *
 * Fetches each page under engagement scope (bound egress route when present)
 * and reduces it to the inputs a tester actually needs next: endpoints and
 * their query-parameter names, plus the set of form field names declared in
 * the markup. This is the discovery layer for authz-matrix and injection
 * work; it makes no requests beyond the listed pages.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;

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

/** Form field names (`name=` on input/select/textarea) in page markup, sorted. */
export function extractFormFields(html: string): string[] {
  const fields = new Set<string>();
  const pattern = /<(?:input|select|textarea)\b[^>]*\bname\s*=\s*["']([^"'\s>]{1,128})["']/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    fields.add(match[1]);
    if (fields.size >= 200) break;
  }
  return [...fields].sort();
}

interface FetchedPage {
  status: number;
  text: string;
  bodySha256: string;
  truncated: boolean;
  contentType?: string;
}

/** Fetches one page under per-request authorization; bound route wins. */
async function fetchPage(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<FetchedPage> {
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
      headers: { Accept: "text/html,*/*" },
    });
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    const contentType = response.headers.get("content-type") ?? undefined;
    return {
      status: response.status,
      text: truncated ? raw.slice(0, maxBytes) : raw,
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      truncated,
      ...(contentType ? { contentType } : {}),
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

export const paramMiningDriver: ProviderDriver = {
  id: "native-param-mining",
  capability: "web.param-mining",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native parameter miner",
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
        description: "Absolute page URLs to fetch and mine (each is scope-checked before the request).",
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
      notes: ["in-process mining; pages are fetched under engagement scope and reduced to bounded facts"],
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
        const page = await fetchPage(url, engagement, timeoutMs, maxBytes, signal, egress);
        const endpoints = extractJsEndpoints(page.text);
        observations.push(observation("web_page_params", url.toString(), {
          status: page.status,
          bodySha256: page.bodySha256,
          truncated: page.truncated,
          ...(page.contentType ? { contentType: page.contentType } : {}),
          endpoints,
          endpointCount: endpoints.length,
          queryParams: extractQueryParams(endpoints),
          formFields: extractFormFields(page.text),
        }, index));
        if (page.truncated) {
          notes.push(`${url.toString()} truncated at ${maxBytes} bytes; mining covers the retained prefix`);
        }
      }

      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const PARAM_MINING_REQUIREMENT: ToolRequirement = {
  tool: "native-param-mining",
  executables: [],
  versionArgs: [],
  description: "In-process web parameter miner; ships with the harness",
};
