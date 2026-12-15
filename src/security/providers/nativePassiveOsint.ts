import { checkTarget } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  NativeEgressTransport,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native passive OSINT lookups.
 *
 * Two zero-touch sources about a domain, neither of which contacts the
 * target: the Wayback Machine CDX index (URLs the archive has seen) and
 * crt.sh certificate-transparency logs (hostnames certificates were issued
 * for). The domain is query data for a lookup service; the request itself
 * travels the bound egress route when one is configured, exactly like every
 * other native provider, and never via a scope check against the lookup
 * host (it is not the engagement target).
 */

const DEFAULT_MAX_BYTES = 1024 * 1024;
const MAX_URLS = 1000;
const MAX_HOSTNAMES = 1000;
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim().toLowerCase() : "";
}

export function domainFrom(args: Record<string, unknown>): string {
  const domain = stringArg(args, "domain");
  if (!domain) throw new Error("domain is required.");
  if (!DOMAIN_PATTERN.test(domain)) {
    throw new Error("domain must be a bare hostname (no scheme, path, or port), e.g. example.edu.");
  }
  return domain;
}

interface LookupResponse {
  status: number;
  text: string;
  truncated: boolean;
}

/** GETs one lookup URL; the bound egress route wins over direct fetch. */
async function fetchLookup(
  url: URL,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<LookupResponse> {
  if (egress) {
    const routed = await egress.request({
      url: url.toString(),
      method: "GET",
      timeoutMs,
      maxBodyBytes: maxBytes,
      ...(signal ? { signal } : {}),
    });
    return { status: routed.status, text: routed.text, truncated: routed.truncated };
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
      headers: { Accept: "application/json" },
    });
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    return { status: response.status, text: truncated ? raw.slice(0, maxBytes) : raw, truncated };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function timeoutAndCap(args: Record<string, unknown>): { timeoutMs: number; maxBytes: number; limit: number } {
  return {
    timeoutMs: Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 20_000) || 20_000)),
    maxBytes: Math.min(2_097_152, Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES)),
    limit: Math.min(MAX_URLS, Math.max(1, Number(args.limit ?? 500) || 500)),
  };
}

/** Parses Wayback CDX JSON (first row is the field header) into deduped URLs. */
export function parseWaybackCdx(text: string, limit: number): string[] {
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const urls = new Set<string>();
  for (const row of rows.slice(1)) {
    if (Array.isArray(row) && typeof row[0] === "string" && row[0]) urls.add(row[0]);
    if (urls.size >= limit) break;
  }
  return [...urls];
}

/** Parses crt.sh JSON into deduped bare hostnames (wildcards preserved). */
export function parseCrtSh(text: string, limit: number): string[] {
  let rows: unknown;
  try {
    rows = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const hostnames = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    for (const name of value.split("\n")) {
      const cleaned = name.trim().toLowerCase();
      if (cleaned) hostnames.add(cleaned);
    }
  };
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    add((row as { name_value?: unknown }).name_value);
    add((row as { common_name?: unknown }).common_name);
    if (hostnames.size >= limit) break;
  }
  return [...hostnames].slice(0, limit);
}

const DOMAIN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    domain: {
      type: "string",
      minLength: 1,
      maxLength: 253,
      description: "Bare target domain to look up, e.g. example.edu. The target is never contacted.",
    },
    limit: { type: "integer", minimum: 1, maximum: MAX_URLS },
    timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
    maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
  },
  required: ["domain"],
};

export const waybackDriver: ProviderDriver = {
  id: "native-wayback-cdx",
  capability: "osint.wayback",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native Wayback CDX lookup",
  schema: DOMAIN_SCHEMA,
  requestCeiling: () => 1,
  build(args): ProviderInvocation {
    const domain = domainFrom(args);
    return {
      argv: [],
      targets: [domain],
      requests: 1,
      notes: ["passive lookup against the Wayback CDX index; the target is never contacted"],
    };
  },
  parse(): ProviderParseResult {
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const domain = domainFrom(args);
      // The domain names the thing being looked up; verify it is in scope as
      // a target before spending a request on intelligence about it.
      const decision = checkTarget(engagement, `https://${domain}/`, "GET");
      if (!decision.allowed) {
        throw new Error(`Scope denied for ${domain}: ${decision.reason ?? "out of scope"}`);
      }
      const { timeoutMs, maxBytes, limit } = timeoutAndCap(args);
      const query = new URLSearchParams({
        url: `${domain}/*`,
        output: "json",
        fl: "original",
        collapse: "urlkey",
        filter: "statuscode:200",
        limit: String(limit),
      });
      const apiUrl = new URL(`https://web.archive.org/cdx/search/cdx?${query.toString()}`);
      const response = await fetchLookup(apiUrl, timeoutMs, maxBytes, signal, egress);
      const urls = parseWaybackCdx(response.text, limit);
      const obs: NormalizedObservation = observation("wayback_url_set", domain, {
        status: response.status,
        truncated: response.truncated,
        urlCount: urls.length,
        urls,
      }, 0);
      return {
        observations: [obs],
        malformed: 0,
        notes: [response.truncated ? `CDX response truncated at ${maxBytes} bytes` : "passive archive index only; archived URLs were not fetched"],
      };
    },
  },
};

export const ctLogsDriver: ProviderDriver = {
  id: "native-ctlogs",
  capability: "osint.ctlogs",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native certificate-transparency lookup",
  schema: DOMAIN_SCHEMA,
  requestCeiling: () => 1,
  build(args): ProviderInvocation {
    const domain = domainFrom(args);
    return {
      argv: [],
      targets: [domain],
      requests: 1,
      notes: ["passive lookup against crt.sh CT logs; the target is never contacted"],
    };
  },
  parse(): ProviderParseResult {
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const domain = domainFrom(args);
      const decision = checkTarget(engagement, `https://${domain}/`, "GET");
      if (!decision.allowed) {
        throw new Error(`Scope denied for ${domain}: ${decision.reason ?? "out of scope"}`);
      }
      const { timeoutMs, maxBytes, limit } = timeoutAndCap(args);
      const apiUrl = new URL(`https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&output=json`);
      const response = await fetchLookup(apiUrl, timeoutMs, maxBytes, signal, egress);
      const hostnames = parseCrtSh(response.text, limit);
      const obs: NormalizedObservation = observation("ct_hostname_set", domain, {
        status: response.status,
        truncated: response.truncated,
        hostnameCount: hostnames.length,
        hostnames,
      }, 0);
      return {
        observations: [obs],
        malformed: 0,
        notes: [response.truncated ? `crt.sh response truncated at ${maxBytes} bytes` : "certificate-transparency records only; listed hostnames were not contacted"],
      };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const PASSIVE_OSINT_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  "native-wayback-cdx": {
    tool: "native-wayback-cdx",
    executables: [],
    versionArgs: [],
    description: "In-process Wayback CDX lookup; ships with the harness",
  },
  "native-ctlogs": {
    tool: "native-ctlogs",
    executables: [],
    versionArgs: [],
    description: "In-process crt.sh CT-log lookup; ships with the harness",
  },
};

export const PASSIVE_OSINT_DRIVERS: readonly ProviderDriver[] = [waybackDriver, ctLogsDriver];
