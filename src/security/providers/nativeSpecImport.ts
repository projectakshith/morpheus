import fs from "node:fs/promises";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation, resolveInsideWorkspace } from "./types.js";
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
 * Native OpenAPI spec importer.
 *
 * Loads an OpenAPI/Swagger JSON document — from a scope-checked URL or a
 * workspace file — and reduces it to an operations inventory: method, path,
 * operationId, parameter names/locations, whether security is declared, and
 * deprecation. This is the input the authorization-matrix and contract
 * tooling consume; fetching a spec never touches the API itself.
 */

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_OPERATIONS = 1000;
const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

export interface ApiOperation {
  method: string;
  path: string;
  operationId: string | null;
  parameters: { name: string; in: string }[];
  hasSecurity: boolean;
  deprecated: boolean;
}

export interface ParsedSpec {
  title: string | null;
  version: string | null;
  operations: ApiOperation[];
}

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

/**
 * Parses an OpenAPI JSON document into operations. Returns null when the
 * text is not JSON, has no `paths` object, or is not an OpenAPI document.
 * Path-level parameters are merged into each operation; `$ref` parameters
 * are recorded by their ref tail name rather than resolved.
 */
export function parseOpenApi(text: string): ParsedSpec | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const root = doc as Record<string, unknown>;
  const paths = root.paths;
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) return null;

  const info = (root.info && typeof root.info === "object" ? root.info : {}) as Record<string, unknown>;
  const globalSecurity = Array.isArray(root.security) && root.security.length > 0;
  const operations: ApiOperation[] = [];

  const readParams = (value: unknown): { name: string; in: string }[] => {
    if (!Array.isArray(value)) return [];
    const params: { name: string; in: string }[] = [];
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      if (typeof record.name === "string" && typeof record.in === "string") {
        params.push({ name: record.name, in: record.in });
      } else if (typeof record.$ref === "string") {
        params.push({ name: record.$ref.split("/").pop() ?? "$ref", in: "ref" });
      }
    }
    return params;
  };

  for (const [apiPath, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const item = pathItem as Record<string, unknown>;
    const pathParams = readParams(item.parameters);
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation || typeof operation !== "object") continue;
      const record = operation as Record<string, unknown>;
      const seen = new Set<string>();
      const parameters = [...pathParams, ...readParams(record.parameters)].filter(param => {
        const key = `${param.in}:${param.name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      operations.push({
        method: method.toUpperCase(),
        path: apiPath,
        operationId: typeof record.operationId === "string" ? record.operationId : null,
        parameters,
        hasSecurity: globalSecurity || (Array.isArray(record.security) && record.security.length > 0),
        deprecated: record.deprecated === true,
      });
      if (operations.length >= MAX_OPERATIONS) break;
    }
    if (operations.length >= MAX_OPERATIONS) break;
  }

  return {
    title: typeof info.title === "string" ? info.title : null,
    version: typeof info.version === "string" ? info.version : null,
    operations,
  };
}

interface FetchedSpec {
  text: string;
  truncated: boolean;
}

/** GETs one spec URL under per-request authorization; bound route wins. */
async function fetchSpec(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<FetchedSpec> {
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
    return { text: routed.text, truncated: routed.truncated };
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
    return { text: truncated ? raw.slice(0, maxBytes) : raw, truncated };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function sourceFrom(args: Record<string, unknown>, workspaceRoot: string): { kind: "url"; url: URL; target: string } | { kind: "path"; absolute: string; target: string } {
  const urlRaw = stringArg(args, "url");
  const pathRaw = stringArg(args, "path");
  if (urlRaw && pathRaw) throw new Error("Provide exactly one of url or path, not both.");
  if (urlRaw) {
    const url = parseUrl(urlRaw, "url");
    return { kind: "url", url, target: url.toString() };
  }
  if (pathRaw) {
    const absolute = resolveInsideWorkspace(workspaceRoot, pathRaw, "path");
    return { kind: "path", absolute, target: pathRaw };
  }
  throw new Error("Either url or path is required.");
}

export const specImportDriver: ProviderDriver = {
  id: "native-spec-import",
  capability: "api.spec-import",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native OpenAPI spec importer",
  // Dual-mode (URL fetch or local file): localOnly keeps file paths out of
  // host-scope filtering; URL mode is scope-checked per request in fetchSpec.
  localOnly: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute URL of an OpenAPI/Swagger JSON document (scope-checked before fetch). Mutually exclusive with path.",
      },
      path: {
        type: "string",
        minLength: 1,
        maxLength: 1024,
        description: "Workspace-relative path to a local OpenAPI/Swagger JSON file. Mutually exclusive with url.",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 8_388_608 },
    },
    required: [],
  },
  requestCeiling(args) {
    return stringArg(args, "url") ? 1 : 0;
  },
  build(args, context: DriverBuildContext): ProviderInvocation {
    const source = sourceFrom(args, context.workspaceRoot);
    return {
      argv: [],
      targets: [source.target],
      requests: source.kind === "url" ? 1 : 0,
      notes: [source.kind === "url"
        ? "spec fetched under engagement scope; the API itself is not called"
        : "local spec file parsed in-process; no network requests"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, workspaceRoot, signal, egress }): Promise<ProviderParseResult> {
      const root = workspaceRoot ?? process.cwd();
      const source = sourceFrom(args, root);
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 20_000) || 20_000));
      const maxBytes = Math.min(
        8_388_608,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      let text: string;
      let truncated = false;
      if (source.kind === "url") {
        const fetched = await fetchSpec(source.url, engagement, timeoutMs, maxBytes, signal, egress);
        text = fetched.text;
        truncated = fetched.truncated;
      } else {
        const buffer = await fs.readFile(source.absolute);
        truncated = buffer.length > maxBytes;
        text = buffer.subarray(0, maxBytes).toString("utf8");
      }

      const parsed = parseOpenApi(text);
      if (!parsed) {
        throw new Error("Document is not a parseable OpenAPI JSON spec (missing paths object). YAML specs are not supported in this build.");
      }

      const observations: NormalizedObservation[] = parsed.operations.map((operation, index) =>
        observation("api_operation", source.target, {
          method: operation.method,
          path: operation.path,
          operationId: operation.operationId,
          parameters: operation.parameters,
          parameterNames: operation.parameters.map(param => param.name),
          hasSecurity: operation.hasSecurity,
          deprecated: operation.deprecated,
        }, index),
      );

      const notes = [
        `spec "${parsed.title ?? "(untitled)"}"${parsed.version ? ` v${parsed.version}` : ""}: ${parsed.operations.length} operation(s) inventoried`,
      ];
      if (truncated) notes.push(`document truncated at ${maxBytes} bytes; operations beyond the bound are unexamined`);
      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const SPEC_IMPORT_REQUIREMENT: ToolRequirement = {
  tool: "native-spec-import",
  executables: [],
  versionArgs: [],
  description: "In-process OpenAPI spec importer; ships with the harness",
};
