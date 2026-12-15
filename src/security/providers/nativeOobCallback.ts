import http from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { checkTarget, type Engagement } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native out-of-band callback probe.
 *
 * Starts an ephemeral HTTP listener on loopback, substitutes its URL for
 * `{callback}` in the target URL, triggers the request, then waits a bounded
 * window for the target to call back (the SSRF/blind-injection proof). Hits
 * are reduced to method, path-after-nonce, query-parameter names, and header
 * names — callback header *values* (which may carry credentials) are never
 * persisted. The listener is HTTP-only and loopback-only in this build: a
 * target that cannot reach this host (remote cloud, tunneled egress) will
 * simply not call back, which is reported as zero hits, not as safety.
 */

interface CallbackHit {
  method: string;
  path: string;
  queryParams: string[];
  headerNames: string[];
  userAgent: string | null;
  atMs: number;
}

function stringArg(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === "string" ? args[key].trim() : "";
}

function templateFrom(args: Record<string, unknown>): string {
  const url = stringArg(args, "url");
  if (!url) throw new Error("url is required and must contain the {callback} placeholder.");
  if (!url.includes("{callback}")) {
    throw new Error("url must contain the literal {callback} placeholder where the callback URL should be substituted.");
  }
  let parsed: URL;
  try {
    parsed = new URL(url.replace("{callback}", "http://callback.invalid/"));
  } catch {
    throw new Error("url must be an absolute http:// or https:// URL with a {callback} placeholder.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("url only allows http:// and https:// URLs.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("url must not embed credentials; use a header instead.");
  }
  return url;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted while waiting for callbacks"));
    };
    if (signal?.aborted) {
      clearTimeout(timer);
      reject(new Error("aborted while waiting for callbacks"));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export const oobCallbackDriver: ProviderDriver = {
  id: "native-oob-callback",
  capability: "oob.callbacks",
  executable: "",
  parserVersion: "1",
  effects: ["read", "external"],
  displayName: "native OOB callback probe",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      url: {
        type: "string",
        minLength: 1,
        maxLength: 4096,
        description: "Absolute target URL containing the literal {callback} placeholder, e.g. https://target.example/fetch?u={callback}. The placeholder is replaced with a live loopback callback URL.",
      },
      waitMs: {
        type: "integer",
        minimum: 500,
        maximum: 60000,
        description: "How long to wait for a callback after triggering (default 10000).",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
    },
    required: ["url"],
  },
  requestCeiling: () => 1,
  build(args): ProviderInvocation {
    const template = templateFrom(args);
    const probe = new URL(template.replace("{callback}", "http://callback.invalid/"));
    return {
      argv: [],
      targets: [`${probe.protocol}//${probe.host}${probe.pathname}`],
      requests: 1,
      notes: ["one trigger request with a substituted loopback callback URL, then a bounded wait; listener is HTTP/loopback only"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, signal }): Promise<ProviderParseResult> {
      const template = templateFrom(args);
      const waitMs = Math.min(60_000, Math.max(500, Number(args.waitMs ?? 10_000) || 10_000));
      const timeoutMs = Math.min(60_000, Math.max(1_000, Number(args.timeoutMs ?? 15_000) || 15_000));

      const nonce = randomBytes(16).toString("hex");
      const hits: CallbackHit[] = [];
      const startedAt = Date.now();

      const server = http.createServer((req, res) => {
        const rawUrl = req.url ?? "/";
        const pathAfterNonce = rawUrl.startsWith(`/${nonce}`)
          ? rawUrl.slice(nonce.length + 1) || "/"
          : rawUrl;
        let queryParams: string[] = [];
        try {
          queryParams = [...new URL(rawUrl, "http://127.0.0.1").searchParams.keys()];
        } catch {
          queryParams = [];
        }
        hits.push({
          method: req.method ?? "GET",
          path: pathAfterNonce,
          queryParams,
          headerNames: Object.keys(req.headers).sort(),
          userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"].slice(0, 256) : null,
          atMs: Date.now() - startedAt,
        });
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("morpheus-oob-ok");
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });

      try {
        const address = server.address() as { port: number };
        const callbackUrl = `http://127.0.0.1:${address.port}/${nonce}`;
        const triggerUrl = template.split("{callback}").join(encodeURIComponent(callbackUrl));
        const parsedTrigger = new URL(triggerUrl);

        const decision = checkTarget(engagement, parsedTrigger.toString(), "GET");
        if (!decision.allowed) {
          throw new Error(`Scope denied for ${parsedTrigger.hostname}: ${decision.reason ?? "out of scope"}`);
        }

        let triggerStatus: number | null = null;
        let triggerError: string | null = null;
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const response = await fetch(parsedTrigger.toString(), {
              method: "GET",
              redirect: "manual",
              signal: controller.signal,
            });
            triggerStatus = response.status;
            await response.text().catch(() => "");
          } finally {
            clearTimeout(timer);
          }
        } catch (error) {
          triggerError = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
        }

        await delay(waitMs, signal);

        const redactedTrigger = `${parsedTrigger.protocol}//${parsedTrigger.host}${parsedTrigger.pathname}`;
        const obs: NormalizedObservation = observation("oob_callback_result", redactedTrigger, {
          verdict: hits.length > 0 ? "supported" : "contradicted",
          hitCount: hits.length,
          hits,
          triggerStatus,
          ...(triggerError ? { triggerError } : {}),
          callbackNonceFingerprint: createHash("sha256").update(nonce).digest("hex"),
          waitMs,
        }, 0);

        return {
          observations: [obs],
          malformed: 0,
          notes: [
            hits.length > 0
              ? `target called back ${hits.length} time(s); the substituted URL was fetched server-side`
              : "no callback received within the wait window; this does not prove the endpoint ignores the parameter (the listener is loopback-only)",
            "callback header values are never persisted; only header names, path, and parameter names are recorded",
          ],
        };
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const OOB_CALLBACK_REQUIREMENT: ToolRequirement = {
  tool: "native-oob-callback",
  executables: [],
  versionArgs: [],
  description: "In-process loopback OOB callback listener; ships with the harness",
};
