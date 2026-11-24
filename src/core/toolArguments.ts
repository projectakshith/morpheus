import type { ToolDefinition, ToolParameterSchema } from "./types";

export type ArgumentDiagnosticCode =
  | "INVALID_JSON"
  | "MISSING_FIELD"
  | "UNKNOWN_FIELD"
  | "WRONG_TYPE"
  | "OUT_OF_RANGE"
  | "INVALID_FORMAT"
  | "INVALID_ENUM"
  | "NOT_UNIQUE"
  | "NO_MATCH"
  | "UNRESOLVED_REFERENCE";

export interface ToolArgumentDiagnostic {
  code: ArgumentDiagnosticCode;
  /** RFC 6901 JSON Pointer to the offending value, "" for the root. */
  path: string;
  expected?: string;
  received?: string;
  message: string;
  correction: string;
}

const MAX_DIAGNOSTICS = 20;
const MAX_RECEIVED_CHARS = 80;
const MAX_REF_DEPTH = 8;

export function parseToolArguments(raw: string): Record<string, unknown> {
  const args: unknown = JSON.parse(raw || "{}");
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return args as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bounded(value: unknown): string {
  let rendered: string;
  try {
    rendered = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
  } catch {
    rendered = String(value);
  }
  const text = rendered.length > MAX_RECEIVED_CHARS ? `${rendered.slice(0, MAX_RECEIVED_CHARS)}…` : rendered;
  return redact(text);
}

/** Diagnostics must never leak secrets carried in tool arguments. */
function redact(value: string): string {
  return value
    .replace(/\b(?:ey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,})/g, "<redacted-jwt>")
    .replace(/\b(?:ghp|gho|ghs|ghu|github_pat|xox[abprs]|sk|pk|rk|AKIA|ASIA)[_-]?[A-Za-z0-9]{8,}\b/g, "<redacted-token>")
    .replace(/\b(?:password|passwd|secret|token|api[_-]?key|authorization)\b"?\s*[:=]\s*"?[^\s",}]{4,}/gi, "$&".replace(/[^\s",}]{4,}$/, "<redacted>"));
}

function pointer(base: string, token: string | number): string {
  return `${base}/${String(token).replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case "null": return value === null;
    case "object": return isRecord(value);
    case "array": return Array.isArray(value);
    case "integer": return typeof value === "number" && Number.isSafeInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    default: return true;
  }
}

const HOSTNAME = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*\.?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

function formatMatches(value: string, format: string): boolean {
  switch (format) {
    case "hostname": return HOSTNAME.test(value) && !IPV4.test(value);
    case "ipv4": return IPV4.test(value);
    case "uri":
    case "url": {
      try {
        const parsed = new URL(value);
        return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
      } catch { return false; }
    }
    case "date-time": return !Number.isNaN(Date.parse(value));
    case "email": return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case "uuid": return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
    case "uri-reference": return !/[\s\\]/.test(value) && !value.includes("\0");
    case "path": return !value.includes("\0") && !value.split(/[\\/]+/).includes("..");
    case "sha256": return /^[a-f0-9]{64}$/.test(value);
    default: return true;
  }
}

interface ValidateState {
  readonly root: ToolParameterSchema;
  readonly diagnostics: ToolArgumentDiagnostic[];
  readonly seen: Set<object>;
}

function resolveRef(schema: ToolParameterSchema, state: ValidateState): ToolParameterSchema | null {
  let current: ToolParameterSchema = schema;
  for (let depth = 0; depth < MAX_REF_DEPTH; depth += 1) {
    const ref = current.$ref;
    if (typeof ref !== "string") return current;
    if (!ref.startsWith("#/")) return null;
    let target: unknown = state.root;
    for (const token of ref.slice(2).split("/")) {
      const key = token.replace(/~1/g, "/").replace(/~0/g, "~");
      if (!isRecord(target)) return null;
      target = target[key];
    }
    if (!isRecord(target)) return null;
    current = target as ToolParameterSchema;
  }
  return null;
}

function push(state: ValidateState, diagnostic: ToolArgumentDiagnostic): boolean {
  state.diagnostics.push(diagnostic);
  return state.diagnostics.length < MAX_DIAGNOSTICS;
}

function validateValue(value: unknown, rawSchema: ToolParameterSchema, location: string, state: ValidateState): void {
  if (state.diagnostics.length >= MAX_DIAGNOSTICS) return;
  if (isRecord(value)) {
    if (state.seen.has(value)) return;
    state.seen.add(value);
  }

  const schema = resolveRef(rawSchema, state);
  if (!schema) {
    push(state, {
      code: "UNRESOLVED_REFERENCE",
      path: location,
      expected: "a resolvable local $ref",
      message: `Cannot resolve schema reference ${JSON.stringify(rawSchema.$ref ?? "")}.`,
      correction: "Report this as a schema defect; do not retry the call.",
    });
    return;
  }

  const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.some(type => typeMatches(value, type))) {
    push(state, {
      code: "WRONG_TYPE",
      path: location,
      expected: types.join(" or "),
      received: bounded(value),
      message: `${location || "arguments"} must be ${types.join(" or ")}.`,
      correction: `Provide a value of type ${types[0]}.`,
    });
    return;
  }

  if (schema.const !== undefined && value !== schema.const) {
    push(state, {
      code: "INVALID_ENUM",
      path: location,
      expected: bounded(schema.const),
      received: bounded(value),
      message: `${location || "arguments"} must equal the only supported value.`,
      correction: `Use ${bounded(schema.const)}.`,
    });
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value as never)) {
    push(state, {
      code: "INVALID_ENUM",
      path: location,
      expected: schema.enum.map(entry => bounded(entry)).join(", "),
      received: bounded(value),
      message: `${location || "arguments"} must match a declared enum value.`,
      correction: `Use one of: ${schema.enum.map(entry => String(entry)).join(", ")}.`,
    });
  }

  if (typeof value === "string") {
    const minLength = schema.minLength;
    const maxLength = schema.maxLength;
    if (typeof minLength === "number" && value.length < minLength) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at least ${minLength} characters`,
        received: String(value.length), message: `${location} is too short.`, correction: `Provide at least ${minLength} characters.`,
      });
    }
    if (typeof maxLength === "number" && value.length > maxLength) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at most ${maxLength} characters`,
        received: String(value.length), message: `${location} is too long.`, correction: `Shorten to at most ${maxLength} characters.`,
      });
    }
    if (typeof schema.pattern === "string") {
      let matched = true;
      try { matched = new RegExp(schema.pattern).test(value); } catch { matched = true; }
      if (!matched) {
        push(state, {
          code: "INVALID_FORMAT", path: location, expected: `pattern ${schema.pattern}`,
          received: bounded(value), message: `${location} does not match the required pattern.`,
          correction: `Match the pattern ${schema.pattern}.`,
        });
      }
    }
    if (typeof schema.format === "string" && !formatMatches(value, schema.format)) {
      push(state, {
        code: "INVALID_FORMAT", path: location, expected: schema.format,
        received: bounded(value), message: `${location} is not a valid ${schema.format}.`,
        correction: `Provide a valid ${schema.format} value.`,
      });
    }
  }

  if (typeof value === "number") {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
    if (typeof minimum === "number" && value < minimum) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `>= ${minimum}`, received: String(value),
        message: `${location} is below the minimum.`, correction: `Use a value of at least ${minimum}.`,
      });
    }
    if (typeof maximum === "number" && value > maximum) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `<= ${maximum}`, received: String(value),
        message: `${location} is above the maximum.`, correction: `Use a value of at most ${maximum}.`,
      });
    }
    if (typeof exclusiveMinimum === "number" && value <= exclusiveMinimum) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `> ${exclusiveMinimum}`, received: String(value),
        message: `${location} must be greater than the exclusive minimum.`,
        correction: `Use a value greater than ${exclusiveMinimum}.`,
      });
    }
    if (typeof exclusiveMaximum === "number" && value >= exclusiveMaximum) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `< ${exclusiveMaximum}`, received: String(value),
        message: `${location} must be less than the exclusive maximum.`,
        correction: `Use a value less than ${exclusiveMaximum}.`,
      });
    }
  }

  if (Array.isArray(value)) {
    const minItems = schema.minItems;
    const maxItems = schema.maxItems;
    if (typeof minItems === "number" && value.length < minItems) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at least ${minItems} items`, received: String(value.length),
        message: `${location} has too few items.`, correction: `Provide at least ${minItems} item(s).`,
      });
    }
    if (typeof maxItems === "number" && value.length > maxItems) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at most ${maxItems} items`, received: String(value.length),
        message: `${location} has too many items.`, correction: `Provide at most ${maxItems} item(s).`,
      });
    }
    if (schema.uniqueItems === true) {
      const rendered = value.map(item => bounded(item));
      if (new Set(rendered).size !== rendered.length) {
        push(state, {
          code: "NOT_UNIQUE", path: location, expected: "unique items", received: String(value.length),
          message: `${location} contains duplicate items.`, correction: "Remove duplicate entries.",
        });
      }
    }
    if (schema.items) value.forEach((item, index) => validateValue(item, schema.items!, pointer(location, index), state));
  }

  if (isRecord(value)) {
    const properties = schema.properties ?? {};
    const required = schema.required ?? [];
    const additional = schema.additionalProperties;
    for (const key of required) {
      if (!Object.hasOwn(value, key)) {
        push(state, {
          code: "MISSING_FIELD", path: pointer(location, key), expected: "required field",
          message: `${pointer(location, key)} is required.`,
          correction: `Add ${key}${properties[key] ? ` as ${describeType(properties[key])}` : ""}.`,
        });
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (state.diagnostics.length >= MAX_DIAGNOSTICS) break;
      if (Object.hasOwn(properties, key)) {
        validateValue(child, properties[key], pointer(location, key), state);
        continue;
      }
      if (additional === false) {
        push(state, {
          code: "UNKNOWN_FIELD", path: pointer(location, key), expected: "a declared field",
          received: bounded(key), message: `${pointer(location, key)} is not a supported argument.`,
          correction: `Remove ${key}. Supported fields: ${Object.keys(properties).join(", ") || "(none)"}.`,
        });
      } else if (isRecord(additional)) {
        validateValue(child, additional as ToolParameterSchema, pointer(location, key), state);
      }
    }
    const minProperties = schema.minProperties;
    const maxProperties = schema.maxProperties;
    const count = Object.keys(value).length;
    if (typeof minProperties === "number" && count < minProperties) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at least ${minProperties} properties`, received: String(count),
        message: `${location} has too few properties.`, correction: `Provide at least ${minProperties} field(s).`,
      });
    }
    if (typeof maxProperties === "number" && count > maxProperties) {
      push(state, {
        code: "OUT_OF_RANGE", path: location, expected: `at most ${maxProperties} properties`, received: String(count),
        message: `${location} has too many properties.`, correction: `Provide at most ${maxProperties} field(s).`,
      });
    }
  }

  const branches = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(branches) && branches.length) {
    const matches = branches.filter(branch => {
      const probe: ValidateState = { root: state.root, diagnostics: [], seen: new Set(state.seen) };
      validateValue(value, branch as ToolParameterSchema, location, probe);
      return probe.diagnostics.length === 0;
    }).length;
    const satisfied = schema.oneOf ? matches === 1 : matches >= 1;
    if (!satisfied) {
      push(state, {
        code: "NO_MATCH", path: location,
        expected: branches.map(branch => describeType(branch as ToolParameterSchema)).join(" | "),
        received: bounded(value),
        message: `${location || "arguments"} matches no allowed variant.`,
        correction: `Provide one of: ${branches.map(branch => describeType(branch as ToolParameterSchema)).join(" | ")}.`,
      });
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) validateValue(value, branch as ToolParameterSchema, location, state);
  }

  if (schema.if && schema.then) {
    const probe: ValidateState = { root: state.root, diagnostics: [], seen: new Set(state.seen) };
    validateValue(value, schema.if as ToolParameterSchema, location, probe);
    if (probe.diagnostics.length === 0) validateValue(value, schema.then as ToolParameterSchema, location, state);
    else if (schema.else) validateValue(value, schema.else as ToolParameterSchema, location, state);
  }
}

function describeType(schema: ToolParameterSchema): string {
  const parts: string[] = [];
  if (schema.type) parts.push(Array.isArray(schema.type) ? schema.type.join("|") : schema.type);
  if (Array.isArray(schema.enum)) parts.push(`{${schema.enum.map(String).join("|")}}`);
  if (typeof schema.const === "string" || typeof schema.const === "number") parts.push(String(schema.const));
  if (typeof schema.format === "string") parts.push(`<${schema.format}>`);
  if (typeof schema.minimum === "number") parts.push(`>=${schema.minimum}`);
  if (typeof schema.maximum === "number") parts.push(`<=${schema.maximum}`);
  return parts.join(" ") || "value";
}

/**
 * Full structural and semantic validation with machine-readable diagnostics.
 * Never coerces, mutates, or fills defaults in the caller's arguments.
 */
export function validateToolArguments(tool: ToolDefinition, args: Record<string, unknown>): ToolArgumentDiagnostic[] {
  return validateSchemaArguments(tool.parameters, args);
}

/** Validate arguments against a bare JSON Schema root (provider driver schemas). */
export function validateSchemaArguments(schema: ToolParameterSchema, args: Record<string, unknown>): ToolArgumentDiagnostic[] {
  const state: ValidateState = { root: schema, diagnostics: [], seen: new Set() };
  validateValue(args, schema, "", state);
  return state.diagnostics;
}

/** Backwards-compatible string form used by the agent loop and existing tests. */
export function invalidToolArguments(tool: ToolDefinition, args: Record<string, unknown>): string[] {
  return validateToolArguments(tool, args).map(item => `${item.message} (${item.code})`);
}
