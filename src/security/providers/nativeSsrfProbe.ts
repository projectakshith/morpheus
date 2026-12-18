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
 * Native SSRF probe with a benign control URL.
 *
 * Requests the target URL twice: once with the parameter set to a benign
 * control URL, once with it set to the internal URL under test (loopback
 * service, cloud metadata address, …). The probe is "supported" only when
 * the expected marker from the internal service appears in the probe
 * response but not the control response. Morpheus never connects to the
 * internal URL itself — only the target does — so internal addresses in
 * arguments are data, not engagement targets. Blind SSRF (no body echo)
 * belongs to the OOB callback capability, which this marker probe
 * complements rather than duplicates.
 */

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_CONTROL_URL = "http://control.invalid/morpheus-ssrf-control";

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

interface Fetched {
  status: number;
  text: string;
  bodySha256: string;
  truncated: boolean;
}

/** GETs one probe URL under per-request authorization; bound route wins. */
async function fetchProbe(
  url: URL,
  engagement: Engagement,
  timeoutMs: number,
  maxBytes: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<Fetched> {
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
    return { status: routed.status, text: routed.text, bodySha256: routed.bodySha256, truncated: routed.truncated };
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
      truncated,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export const ssrfProbeDriver: ProviderDriver = {
  id: "native-ssrf-probe",
  capability: "ssrf.probe",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native SSRF probe",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Absolute URL of the endpoint whose parameter triggers a server-side fetch (scope-checked per request).",
      },
      param: {
        type: "string",
        minLength: 1,
        maxLength: 128,
        description: "Query parameter the server fetches, e.g. u, url, webhook, callback.",
      },
      internalUrl: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Internal URL the parameter is set to on the probe request, e.g. http://169.254.169.254/latest/meta-data/ or a lab loopback service. Morpheus never connects to it directly; only the target might.",
      },
      controlUrl: {
        type: "string",
        maxLength: 2048,
        description: "Benign URL used for the control request (default http://control.invalid/morpheus-ssrf-control).",
      },
      expectedMarker: {
        type: "string",
        minLength: 1,
        maxLength: 512,
        description: "Text expected in the internal service response (e.g. a metadata field name or lab secret marker) that must appear only in the probe response.",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
      maxBytesPerFile: { type: "integer", minimum: 1024, maximum: 2_097_152 },
    },
    required: ["url", "param", "internalUrl", "expectedMarker"],
  },
  requestCeiling: () => 2,
  build(args): ProviderInvocation {
    const url = parseUrl(stringArg(args, "url"), "url");
    paramFrom(args);
    parseUrl(stringArg(args, "internalUrl"), "internalUrl");
    if (!stringArg(args, "expectedMarker")) throw new Error("expectedMarker is required.");
    return {
      argv: [],
      targets: [url.toString()],
      requests: 2,
      notes: ["control request with benign URL plus one probe with the internal URL; verdict is the marker differential"],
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
      const internalUrl = parseUrl(stringArg(args, "internalUrl"), "internalUrl");
      const controlUrl = stringArg(args, "controlUrl") || DEFAULT_CONTROL_URL;
      parseUrl(controlUrl, "controlUrl");
      const marker = stringArg(args, "expectedMarker");
      if (!marker) throw new Error("expectedMarker is required.");
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));
      const maxBytes = Math.min(
        2_097_152,
        Math.max(1024, Number(args.maxBytesPerFile ?? DEFAULT_MAX_BYTES) || DEFAULT_MAX_BYTES),
      );

      const control = await fetchProbe(
        urlWithParam(baseUrl, param, controlUrl), engagement, timeoutMs, maxBytes, signal, egress,
      );
      const probe = await fetchProbe(
        urlWithParam(baseUrl, param, internalUrl.toString()), engagement, timeoutMs, maxBytes, signal, egress,
      );

      const controlHasMarker = control.text.includes(marker);
      const probeHasMarker = probe.text.includes(marker);
      const supported = probeHasMarker && !controlHasMarker && probe.bodySha256 !== control.bodySha256;

      const obs: NormalizedObservation = observation("ssrf_probe_result", baseUrl.toString(), {
        param,
        verdict: supported ? "supported" : "contradicted",
        internalUrlHost: internalUrl.host,
        internalUrlPath: internalUrl.pathname,
        markerInProbe: probeHasMarker,
        markerInControl: controlHasMarker,
        control: { status: control.status, bodySha256: control.bodySha256, truncated: control.truncated },
        probe: { status: probe.status, bodySha256: probe.bodySha256, truncated: probe.truncated },
      }, 0);

      const notes = [
        supported
          ? "internal marker returned only for the probe URL; the server fetched an attacker-chosen internal address and echoed its content"
          : "no marker differential observed; the parameter may still fetch blindly (test with oob.callbacks) or the marker may not match the internal service",
        "Morpheus connected only to the engagement target; the internal URL was never contacted directly",
      ];
      return { observations: [obs], malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const SSRF_PROBE_REQUIREMENT: ToolRequirement = {
  tool: "native-ssrf-probe",
  executables: [],
  versionArgs: [],
  description: "In-process SSRF marker-differential probe; ships with the harness",
};
