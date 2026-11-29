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
 * Native HTTP verification.
 *
 * A scanner lead is a hypothesis. This provider replays the request twice — the
 * candidate and a control — and reports whether the observed effect is
 * attributable to the candidate or is generic behavior shared by the control.
 *
 * It runs in-process on purpose: verification must work on a host where the
 * scanner that produced the lead was never installed.
 *
 * Verdicts:
 *   supported     the marker appears in the candidate and not in the control
 *   contradicted  the marker appears in the control as well (generic behavior)
 *   unresolved    no control was supplied, so attribution is undetermined
 *
 * A verdict is never "confirmed". Confirmation is a lifecycle transition that
 * needs this evidence plus an operator decision, not a single probe.
 */

const MAX_BODY_BYTES = 512 * 1024;

export type VerifyVerdict = "supported" | "contradicted" | "unresolved";

export interface HttpProbeResult {
  url: string;
  status: number;
  bodySha256: string;
  bodyLength: number;
  truncated: boolean;
  markerFound: boolean;
  contentType?: string;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  return String(args[key] ?? "").trim();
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

/** Fetches one URL under per-request authorization and returns bounded facts. */
async function probe(
  url: URL,
  engagement: Engagement,
  marker: string,
  timeoutMs: number,
  signal?: AbortSignal,
  egress?: NativeEgressTransport,
): Promise<HttpProbeResult> {
  // Defense in depth: the executor already filtered targets, but a redirect or
  // a control URL must also be authorized before a byte leaves this process.
  const decision = checkTarget(engagement, url.toString(), "GET");
  if (!decision.allowed) {
    throw new Error(`Scope denied for ${url.hostname}: ${decision.reason ?? "out of scope"}`);
  }

  // A bound route owns routing, DNS, streaming caps and fail-closed behavior.
  // Using it here is what makes the verifier's evidence describe the same path
  // the rest of the engagement travels.
  if (egress) {
    const routed = await egress.request({
      url: url.toString(),
      method: "GET",
      timeoutMs,
      maxBodyBytes: MAX_BODY_BYTES,
      ...(signal ? { signal } : {}),
    });
    const contentType = routed.headers["content-type"];
    return {
      url: url.toString(),
      status: routed.status,
      bodySha256: routed.bodySha256,
      bodyLength: routed.bodyLength,
      truncated: routed.truncated,
      markerFound: marker ? routed.text.includes(marker) : false,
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
    const truncated = raw.length > MAX_BODY_BYTES;
    const body = truncated ? raw.slice(0, MAX_BODY_BYTES) : raw;
    return {
      url: url.toString(),
      status: response.status,
      bodySha256: createHash("sha256").update(body).digest("hex"),
      bodyLength: body.length,
      truncated,
      markerFound: marker ? body.includes(marker) : false,
      ...(response.headers.get("content-type") ? { contentType: response.headers.get("content-type") ?? undefined } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function verdictFor(candidate: HttpProbeResult, control: HttpProbeResult | null): VerifyVerdict {
  if (!control) return "unresolved";
  // The marker leaking only on the candidate is evidence of an object-specific
  // effect. If the control shows the same marker, the effect is generic.
  if (candidate.markerFound && control.markerFound) return "contradicted";
  if (candidate.markerFound && !control.markerFound) return "supported";
  return "unresolved";
}

export const httpVerifyDriver: ProviderDriver = {
  id: "native-http-verify",
  capability: "http.verify",
  // There is no binary: the executor skips readiness resolution entirely.
  executable: "",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "native HTTP verifier",
  // In-process, so no routing material reaches argv. The transport delegates
  // name resolution to the proxy, hence remoteDns: true for every proxied
  // route this verifier can carry.
  egress: {
    httpProxy: true,
    socks5RemoteDns: true,
    namespace: false,
    tcp: true,
    udp: false,
    rawSockets: false,
    remoteDns: true,
    inProcess: true,
  },
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 8,
        maxLength: 2048,
        description: "The candidate URL carrying the suspected effect.",
      },
      controlUrl: {
        type: "string",
        minLength: 8,
        maxLength: 2048,
        description: "A same-shape URL expected NOT to carry the effect. Without it the verdict is unresolved.",
      },
      matchText: {
        type: "string",
        minLength: 1,
        maxLength: 512,
        description: "Literal text that marks the effect in the response body.",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
    },
    required: ["url"],
  },
  requestCeiling(args) {
    return args.controlUrl ? 2 : 1;
  },
  build(args, context): ProviderInvocation {
    const url = stringArg(args, "url");
    if (!url) throw new Error("url is required.");
    const parsed = parseUrl(url, "url");
    const targets = [parsed.toString()];
    const controlUrl = stringArg(args, "controlUrl");
    if (controlUrl) targets.push(parseUrl(controlUrl, "controlUrl").toString());
    return {
      argv: [],
      targets,
      requests: controlUrl ? 2 : 1,
      notes: [
        controlUrl
          ? "candidate and control are both requested; the verdict is the difference"
          : "no control supplied, so the verdict can only be unresolved",
      ],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal, egress }): Promise<ProviderParseResult> {
      const candidateUrl = parseUrl(stringArg(args, "url"), "url");
      const controlRaw = stringArg(args, "controlUrl");
      const controlUrl = controlRaw ? parseUrl(controlRaw, "controlUrl") : null;
      const marker = stringArg(args, "matchText");
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));

      const candidate = await probe(candidateUrl, engagement, marker, timeoutMs, signal, egress);
      const control = controlUrl ? await probe(controlUrl, engagement, marker, timeoutMs, signal, egress) : null;
      const verdict = verdictFor(candidate, control);

      const observations: NormalizedObservation[] = [
        observation("http_verification", candidateUrl.toString(), {
          verdict,
          hasControl: control !== null,
          matchText: marker || null,
          status: candidate.status,
          markerFound: candidate.markerFound,
          bodySha256: candidate.bodySha256,
          bodyLength: candidate.bodyLength,
          truncated: candidate.truncated,
          ...(candidate.contentType ? { contentType: candidate.contentType } : {}),
          ...(control
            ? {
                controlUrl: control.url,
                controlStatus: control.status,
                controlMarkerFound: control.markerFound,
                controlBodySha256: control.bodySha256,
                controlBodyLength: control.bodyLength,
                controlTruncated: control.truncated,
              }
            : {}),
        }, 0),
      ];

      const notes = [
        verdict === "supported"
          ? "the effect appears only on the candidate; this supports the lead and still requires an operator decision to confirm"
          : verdict === "contradicted"
            ? "the control shows the same effect, so the marker is generic behavior rather than an object-specific finding"
            : "attribution is undetermined: supply controlUrl to separate an object-specific effect from generic behavior",
      ];
      if (candidate.truncated) notes.push(`candidate body truncated at ${MAX_BODY_BYTES} bytes`);

      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const NATIVE_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  "native-http-verify": {
    tool: "native-http-verify",
    executables: [],
    versionArgs: [],
    description: "In-process HTTP verification; ships with the harness",
  },
};

export const NATIVE_DRIVERS: readonly ProviderDriver[] = [httpVerifyDriver];
