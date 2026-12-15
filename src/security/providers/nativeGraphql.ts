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

/**
 * Native GraphQL introspection probe.
 *
 * Sends one bounded introspection query (types + root operation names only)
 * and, optionally, one two-element batching probe. The result is reduced to
 * facts a planner can act on: whether introspection answers at all, the root
 * types, a capped type/kind inventory, GraphQL error messages, and whether
 * the endpoint accepts batched operations. Field-level enumeration is a
 * follow-up driver; this stage establishes reachability and the schema
 * envelope without amplifying traffic.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;
const MAX_TYPES = 500;
const MAX_ERRORS = 10;

const INTROSPECTION_QUERY =
  "{__schema{queryType{name} mutationType{name} types{name kind}}}";
const BATCH_PROBE_BODY = JSON.stringify([
  { query: "{__typename}" },
  { query: "{__typename}" },
]);

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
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

interface GraphqlResponse {
  status: number;
  text: string;
  bodySha256: string;
  truncated: boolean;
}

/** POSTs one JSON body under per-request scope authorization; bound route wins. */
async function postJson(
  url: URL,
  body: string,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<GraphqlResponse> {
  const decision = checkTarget(engagement, url.toString(), "POST");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }
  const headers = { "content-type": "application/json", accept: "application/json" };

  if (egress) {
    const routed = await egress.request({
      url: url.toString(),
      method: "POST",
      timeoutMs,
      maxBodyBytes: maxBytes,
      body,
      headers,
      ...(signal ? { signal } : {}),
    });
    return { status: routed.status, text: routed.text, bodySha256: routed.bodySha256, truncated: routed.truncated };
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url.toString(), {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers,
      body,
    });
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    return {
      status: response.status,
      text: truncated ? raw.slice(0, maxBytes) : raw,
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      truncated,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function errorMessages(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const errors = (payload as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  const messages: string[] = [];
  for (const error of errors) {
    const message = (error as { message?: unknown } | null)?.message;
    if (typeof message === "string") messages.push(message.slice(0, 300));
    if (messages.length >= MAX_ERRORS) break;
  }
  return messages;
}

export interface GraphqlSchemaSummary {
  introspectionEnabled: boolean;
  queryType: string | null;
  mutationType: string | null;
  types: { name: string; kind: string }[];
  typeCount: number;
  errors: string[];
}

/** Reduces a GraphQL JSON response to the bounded schema summary. */
export function summarizeGraphqlResponse(text: string): GraphqlSchemaSummary {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return { introspectionEnabled: false, queryType: null, mutationType: null, types: [], typeCount: 0, errors: ["response was not JSON"] };
  }
  const errors = errorMessages(payload);
  const schema = (payload as { data?: { __schema?: unknown } } | null)?.data?.__schema as
    | { queryType?: { name?: unknown }; mutationType?: { name?: unknown }; types?: unknown }
    | undefined;
  if (!schema || typeof schema !== "object") {
    return { introspectionEnabled: false, queryType: null, mutationType: null, types: [], typeCount: 0, errors };
  }
  const rawTypes = Array.isArray(schema.types) ? schema.types : [];
  const types: { name: string; kind: string }[] = [];
  for (const entry of rawTypes) {
    const name = (entry as { name?: unknown } | null)?.name;
    const kind = (entry as { kind?: unknown } | null)?.kind;
    if (typeof name === "string" && typeof kind === "string") types.push({ name, kind });
    if (types.length >= MAX_TYPES) break;
  }
  return {
    introspectionEnabled: true,
    queryType: typeof schema.queryType?.name === "string" ? schema.queryType.name : null,
    mutationType: typeof schema.mutationType?.name === "string" ? schema.mutationType.name : null,
    types,
    typeCount: rawTypes.length,
    errors,
  };
}

function urlFrom(args: Record<string, unknown>): URL {
  const raw = stringArg(args, "url");
  if (!raw) throw new Error("url is required.");
  return parseUrl(raw, "url");
}

export const graphqlProbeDriver: ProviderDriver = {
  id: "native-graphql-probe",
  capability: "api.graphql",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native GraphQL introspection probe",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute URL of the GraphQL endpoint (scope-checked before the request).",
      },
      probeBatching: {
        type: "boolean",
        description: "Also send a two-element batched __typename probe and report whether batching is accepted.",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["url"],
  },
  requestCeiling(args) {
    return args.probeBatching === true ? 2 : 1;
  },
  build(args): ProviderInvocation {
    const url = urlFrom(args);
    const probeBatching = args.probeBatching === true;
    return {
      argv: [],
      targets: [url.toString()],
      requests: probeBatching ? 2 : 1,
      notes: [probeBatching
        ? "introspection query plus one batched __typename probe"
        : "single introspection query; no field enumeration"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const url = urlFrom(args);
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      const observations: NormalizedObservation[] = [];
      const notes: string[] = [];

      const introspectionBody = JSON.stringify({ query: INTROSPECTION_QUERY });
      const first = await postJson(url, introspectionBody, engagement, timeoutMs, maxBytes, signal, egress);
      const summary = summarizeGraphqlResponse(first.text);
      observations.push(observation("graphql_introspection", url.toString(), {
        status: first.status,
        bodySha256: first.bodySha256,
        truncated: first.truncated,
        introspectionEnabled: summary.introspectionEnabled,
        queryType: summary.queryType,
        mutationType: summary.mutationType,
        typeCount: summary.typeCount,
        types: summary.types,
        errors: summary.errors,
      }, 0));
      if (first.truncated) notes.push(`introspection response truncated at ${maxBytes} bytes`);
      if (!summary.introspectionEnabled) {
        notes.push("introspection did not return a schema (disabled or endpoint is not GraphQL); errors are recorded on the observation");
      }

      if (args.probeBatching === true) {
        const batch = await postJson(url, BATCH_PROBE_BODY, engagement, timeoutMs, maxBytes, signal, egress);
        let accepted = false;
        try {
          accepted = Array.isArray(JSON.parse(batch.text));
        } catch {
          accepted = false;
        }
        observations.push(observation("graphql_batching", url.toString(), {
          status: batch.status,
          bodySha256: batch.bodySha256,
          batchingAccepted: accepted,
        }, 1));
        notes.push(accepted
          ? "endpoint answered a batched request with an array response"
          : "endpoint did not accept the batched probe as an array response");
      }

      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const GRAPHQL_PROBE_REQUIREMENT: ToolRequirement = {
  tool: "native-graphql-probe",
  executables: [],
  versionArgs: [],
  description: "In-process GraphQL introspection probe; ships with the harness",
};
