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
 * Native injection probes with paired controls.
 *
 * Every technique first requests the parameter with an inert control value,
 * then with the probe payload, and reports only the *difference*: an error
 * signature present for the payload but not the control, a template
 * arithmetic result appearing only after evaluation, reflected marker text,
 * or a response-time delta consistent with a sleep primitive. A scanner
 * match is never a verdict here — a verdict is the controlled difference,
 * and it is still labelled "supported", never "confirmed".
 *
 * Techniques: sql-error, sql-time (MySQL/PG/MSSQL sleep payloads),
 * ssti (`{{7*7}}` → `49`), cmdi-time (`; sleep 2`), xss-reflect.
 */

export const INJECTION_TECHNIQUES = ["sql-error", "sql-time", "ssti", "cmdi-time", "xss-reflect"] as const;
export type InjectionTechnique = (typeof INJECTION_TECHNIQUES)[number];

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_CONTROL = "morpheuscontrol1";
const SQL_ERROR_PATTERN =
  /(?:sql syntax|mysql_fetch|you have an error in your sql|quoted string not properly terminated|unterminated quoted string|syntax error at or near|ora-\d{5}|postgresql.*error|sqlite.*error|unclosed quotation mark)/i;
const TIME_DELTA_MS = 1500;
const TIME_ABSOLUTE_MS = 1800;

interface ProbeSpec {
  label: string;
  value: string;
  /** Text that must appear in the probe body (but not the control) to support. */
  marker?: string;
  /** Detect SQL error signatures. */
  sqlError?: boolean;
  /** Detect a sleep-sized time delta versus baseline. */
  timed?: boolean;
}

const SPECS: Readonly<Record<InjectionTechnique, readonly ProbeSpec[]>> = {
  "sql-error": [{ label: "single-quote", value: "'", sqlError: true }],
  "sql-time": [
    { label: "mysql-sleep", value: "1' AND SLEEP(2)-- -", timed: true },
    { label: "pg-sleep", value: "1'; SELECT pg_sleep(2)-- -", timed: true },
    { label: "mssql-waitfor", value: "1'; WAITFOR DELAY '0:0:2'-- -", timed: true },
  ],
  ssti: [{ label: "jinja-arithmetic", value: "{{7*7}}", marker: "49" }],
  "cmdi-time": [{ label: "shell-sleep", value: "x; sleep 2", timed: true }],
  "xss-reflect": [{ label: "html-marker", value: "<morpheusxssprobe>", marker: "<morpheusxssprobe>" }],
};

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

function techniqueFrom(args: Record<string, unknown>): InjectionTechnique {
  const technique = stringArg(args, "technique");
  if (!(INJECTION_TECHNIQUES as readonly string[]).includes(technique)) {
    throw new Error(`technique must be one of: ${INJECTION_TECHNIQUES.join(", ")}.`);
  }
  return technique as InjectionTechnique;
}

function paramFrom(args: Record<string, unknown>): string {
  const param = stringArg(args, "param");
  if (!param || !/^[A-Za-z0-9_.\[\]-]{1,128}$/.test(param)) {
    throw new Error("param is required and must be a plain parameter name (letters, digits, _ . [ ] -).");
  }
  return param;
}

function urlWithParam(base: URL, param: string, value: string): URL {
  const url = new URL(base.toString());
  url.searchParams.set(param, value);
  return url;
}

interface TimedFetch {
  status: number;
  text: string;
  bodySha256: string;
  elapsedMs: number;
  truncated: boolean;
}

/** GETs one probe URL under per-request authorization; bound route wins. */
async function fetchTimed(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<TimedFetch> {
  const decision = checkTarget(engagement, url.toString(), "GET");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }
  const started = Date.now();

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
      text: routed.text,
      bodySha256: routed.bodySha256,
      elapsedMs: Date.now() - started,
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
    return {
      status: response.status,
      text: truncated ? raw.slice(0, maxBytes) : raw,
      bodySha256: createHash("sha256").update(raw).digest("hex"),
      elapsedMs: Date.now() - started,
      truncated,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function requestsFor(technique: InjectionTechnique): number {
  return 1 + SPECS[technique].length;
}

export const injectionProbeDriver: ProviderDriver = {
  id: "native-injection-probe",
  capability: "injection.probe",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native injection probe",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute URL of the endpoint under test; the probe parameter is set/replaced on it (scope-checked per request).",
      },
      param: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description: "Query parameter to probe, e.g. q, id,redirect.",
      },
      technique: {
        type: "string",
        enum: [...INJECTION_TECHNIQUES],
        description: "sql-error, sql-time, ssti, cmdi-time, or xss-reflect.",
      },
      controlValue: {
        type: "string",
        maxLength: 256,
        description: "Inert baseline value for the parameter (default morpheuscontrol1).",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["url", "param", "technique"],
  },
  requestCeiling(args) {
    try {
      return requestsFor(techniqueFrom(args));
    } catch {
      return 1;
    }
  },
  build(args): ProviderInvocation {
    const url = parseUrl(stringArg(args, "url"), "url");
    paramFrom(args);
    const technique = techniqueFrom(args);
    return {
      argv: [],
      targets: [url.toString()],
      requests: requestsFor(technique),
      notes: [`${technique}: inert control request plus ${SPECS[technique].length} probe(s); verdict is the controlled difference`],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const baseUrl = parseUrl(stringArg(args, "url"), "url");
      const param = paramFrom(args);
      const technique = techniqueFrom(args);
      const controlValue = stringArg(args, "controlValue") || DEFAULT_CONTROL;
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      const baseline = await fetchTimed(
        urlWithParam(baseUrl, param, controlValue), engagement, timeoutMs, maxBytes, signal, egress,
      );
      const baselineHasSqlError = SQL_ERROR_PATTERN.test(baseline.text);

      const probeResults: Array<Record<string, unknown>> = [];
      let supportedBy: string | null = null;

      for (const spec of SPECS[technique]) {
        const result = await fetchTimed(
          urlWithParam(baseUrl, param, spec.value), engagement, timeoutMs, maxBytes, signal, egress,
        );
        let supported = false;
        let detail = "";
        if (spec.sqlError) {
          const probeHasSqlError = SQL_ERROR_PATTERN.test(result.text);
          supported = probeHasSqlError && !baselineHasSqlError;
          detail = probeHasSqlError
            ? (baselineHasSqlError ? "SQL error signature also present in control" : "SQL error signature only on probe")
            : "no SQL error signature on probe";
        } else if (spec.marker) {
          const inProbe = result.text.includes(spec.marker);
          const inBaseline = baseline.text.includes(spec.marker);
          supported = inProbe && !inBaseline;
          detail = inProbe
            ? (inBaseline ? "marker present in control as well" : "marker appears only on probe")
            : "marker absent on probe";
        } else if (spec.timed) {
          const deltaMs = result.elapsedMs - baseline.elapsedMs;
          supported = deltaMs >= TIME_DELTA_MS && result.elapsedMs >= TIME_ABSOLUTE_MS;
          detail = `elapsed delta ${deltaMs}ms vs control`;
        }
        if (supported && !supportedBy) supportedBy = spec.label;
        probeResults.push({
          label: spec.label,
          status: result.status,
          elapsedMs: result.elapsedMs,
          bodySha256: result.bodySha256,
          supported,
          detail,
        });
      }

      const verdict = supportedBy ? "supported" : "contradicted";
      const observationRecord: NormalizedObservation = observation("injection_probe_result", baseUrl.toString(), {
        technique,
        param,
        verdict,
        supportedBy,
        baseline: {
          status: baseline.status,
          elapsedMs: baseline.elapsedMs,
          bodySha256: baseline.bodySha256,
          sqlErrorSignature: baselineHasSqlError,
        },
        probes: probeResults,
      }, 0);

      const notes = [
        verdict === "supported"
          ? `controlled difference observed via ${supportedBy}; this supports the lead and still requires operator confirmation`
          : "no controlled difference observed for this technique; the parameter may still be vulnerable to other techniques",
      ];
      if (technique === "xss-reflect") {
        notes.push("reflection alone is not execution; confirm the marker is interpreted as markup/script in a browser context before reporting XSS");
      }
      return { observations: [observationRecord], malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const INJECTION_PROBE_REQUIREMENT: ToolRequirement = {
  tool: "native-injection-probe",
  executables: [],
  versionArgs: [],
  description: "In-process control-paired injection probes; ships with the harness",
};
