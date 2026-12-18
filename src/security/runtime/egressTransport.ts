import http from "node:http";
import https from "node:https";
import type { Readable } from "node:stream";
import { createHash } from "node:crypto";
import { SocksProxyAgent } from "socks-proxy-agent";
import { HttpsProxyAgent } from "https-proxy-agent";
import type { EgressDnsPolicy, EgressRoute, StealthEgressBinding } from "./stealthEgress.js";

/**
 * Controlled egress data plane.
 *
 * The runtime — not the model and not the ambient shell — owns how a byte
 * reaches a target. This module executes exactly one bound route and refuses
 * every other path:
 *
 *   direct          Node's own socket, system resolution, no proxy inheritance
 *   socks5h / tor   remote name resolution, so no target DNS escapes locally
 *   http-connect    the proxy opens the tunnel and resolves the name
 *   wireguard-netns refused here; it needs an OS-level namespace this transport
 *                   cannot create, so it fails closed rather than degrading
 *
 * Two rules are enforced structurally rather than by convention:
 *   1. An ambient HTTP_PROXY/ALL_PROXY variable can never influence routing,
 *      because the transport reads no environment at all.
 *   2. A required route that is unavailable raises EGRESS_UNAVAILABLE. There is
 *      no code path that retries over direct networking.
 */

export type EgressErrorCode = "EGRESS_UNAVAILABLE" | "EGRESS_UNSUPPORTED" | "EGRESS_LEAK_DETECTED";

export interface EgressCredential {
  username: string;
  password: string;
}

export interface EgressRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  timeoutMs: number;
  /** Hard cap on retained body bytes; the transfer stops at the cap. */
  maxBodyBytes: number;
}

export interface EgressResponse {
  url: string;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  /** Retained body, decoded as UTF-8. Never longer than maxBodyBytes. */
  text: string;
  bodyLength: number;
  truncated: boolean;
  bodySha256: string;
}

export interface EgressRouteReceipt {
  profileId: string;
  profileFingerprint: string;
  route: EgressRoute;
  dnsPolicy: EgressDnsPolicy;
  directFallback: false;
  /** True when a resolved credential reference was applied to the route. */
  authenticated: boolean;
}

export interface EgressResult {
  response: EgressResponse;
  receipt: EgressRouteReceipt;
}

export interface EgressOptions {
  binding: StealthEgressBinding;
  /** Resolves an opaque credential reference. Never receives raw secrets back. */
  resolveCredential?: (reference: string) => EgressCredential | null | Promise<EgressCredential | null>;
  signal?: AbortSignal;
}

function egressError(code: EgressErrorCode, message: string): Error {
  return new Error(`${code}: ${message}`);
}

/** Removes any endpoint or credential material from text destined for a report. */
function sanitize(value: string): string {
  return value
    .replace(/\/\/[^/@\s]+@/g, "//***@")
    .replace(/\b(socks5h?|https?|socks4a?):\/\/[^\s]+/gi, "$1://***")
    .replace(/\b(?:[A-Za-z0-9_-]{6,}):(?:[^\s@]+)@/g, "***@");
}

function parseTarget(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw egressError("EGRESS_UNAVAILABLE", "the request URL is not a valid absolute URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw egressError("EGRESS_UNSUPPORTED", "this transport only carries http:// and https:// requests.");
  }
  if (parsed.username || parsed.password) {
    throw egressError("EGRESS_UNSUPPORTED", "request URLs must not embed credentials.");
  }
  return parsed;
}

function endpointOf(binding: StealthEgressBinding): URL {
  if (!binding.proxyUrl) throw egressError("EGRESS_UNAVAILABLE", "the bound profile has no reachable endpoint.");
  return new URL(binding.proxyUrl);
}

/**
 * Builds the one agent the binding permits. Returning `undefined` means a
 * deliberately direct socket; it never means "fall back".
 */
function buildAgent(binding: StealthEgressBinding, credential: EgressCredential | null): http.Agent | undefined {
  switch (binding.route) {
    case "direct":
      // Node's default agent opens the socket itself. It consults no proxy
      // environment variable, so a shell setting cannot reroute this request.
      return undefined;
    case "socks5h":
    case "tor": {
      const endpoint = endpointOf(binding);
      if (credential) {
        endpoint.username = encodeURIComponent(credential.username);
        endpoint.password = encodeURIComponent(credential.password);
      }
      // socks5h maps to SOCKS5 with the hostname left unresolved, so the proxy
      // performs DNS. That is the whole point of the remote-only policy.
      return new SocksProxyAgent(endpoint);
    }
    case "http-connect": {
      const endpoint = endpointOf(binding);
      if (credential) {
        endpoint.username = encodeURIComponent(credential.username);
        endpoint.password = encodeURIComponent(credential.password);
      }
      // Always tunnels, including for http:// origins, so the proxy resolves
      // the target name instead of this process.
      return new HttpsProxyAgent(endpoint);
    }
    case "wireguard-netns":
      throw egressError(
        "EGRESS_UNSUPPORTED",
        "a wireguard-netns route needs an OS network namespace, which this transport cannot create.",
      );
  }
}

function isRemoteDns(route: EgressRoute): boolean {
  return route === "socks5h" || route === "tor" || route === "http-connect";
}

async function resolveRouteCredential(
  binding: StealthEgressBinding,
  resolveCredential: EgressOptions["resolveCredential"],
): Promise<EgressCredential | null> {
  if (!binding.credentialRef) return null;
  const resolved = resolveCredential ? await resolveCredential(binding.credentialRef) : null;
  if (!resolved || !resolved.username || !resolved.password) {
    throw egressError("EGRESS_UNAVAILABLE", "the bound credential reference could not be resolved.");
  }
  return resolved;
}

function headerRecord(headers: http.IncomingHttpHeaders): Record<string, string> {
  const record: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) record[name] = value.join(", ");
    else if (value !== undefined) record[name] = value;
  }
  return record;
}

/** Reads at most `cap` bytes, then stops the transfer instead of buffering. */
async function readBounded(stream: Readable, cap: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let kept = 0;
    let truncated = false;

    const finish = (): void => {
      stream.destroy();
      resolve({ bytes: Buffer.concat(chunks), truncated });
    };

    stream.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const remaining = cap - kept;
      if (remaining <= 0) {
        truncated = true;
        finish();
        return;
      }
      const taken = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(taken);
      kept += taken.length;
      if (taken.length < chunk.length) {
        truncated = true;
        finish();
      }
    });
    stream.once("end", () => resolve({ bytes: Buffer.concat(chunks), truncated }));
    stream.once("error", reject);
  });
}

/**
 * Executes one request through the bound route.
 *
 * Every failure is reported as EGRESS_UNAVAILABLE or EGRESS_UNSUPPORTED. A
 * non-2xx HTTP status is a successful delivery of a response, not a route
 * failure, and is returned as-is.
 */
export async function requestThroughEgress(
  request: EgressRequest,
  options: EgressOptions,
): Promise<EgressResult> {
  const target = parseTarget(request.url);
  const { binding } = options;

  // A policy that requires the proxy to resolve names cannot be carried by a
  // route that resolves names here.
  if (binding.dnsPolicy === "remote-only" && !isRemoteDns(binding.route)) {
    throw egressError("EGRESS_LEAK_DETECTED", "the profile requires remote DNS but the route resolves names locally.");
  }

  const credential = await resolveRouteCredential(binding, options.resolveCredential);
  const agent = buildAgent(binding, credential);

  const controller = new AbortController();
  const forwardAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });
  if (options.signal?.aborted) controller.abort();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);

  const transport = target.protocol === "https:" ? https : http;
  const method = (request.method ?? "GET").toUpperCase();

  try {
    const response = await new Promise<EgressResponse>((resolve, reject) => {
      const outgoing = transport.request(target, {
        method,
        agent,
        signal: controller.signal,
        headers: {
          accept: "*/*",
          ...(request.body === undefined ? {} : {
            "content-length": String(Buffer.byteLength(request.body as string | Uint8Array)),
          }),
          ...request.headers,
        },
      }, async incoming => {
        try {
          const { bytes, truncated } = await readBounded(incoming, request.maxBodyBytes);
          resolve({
            url: target.toString(),
            status: incoming.statusCode ?? 0,
            statusText: incoming.statusMessage ?? "",
            headers: headerRecord(incoming.headers),
            text: bytes.toString("utf8"),
            bodyLength: bytes.length,
            truncated,
            bodySha256: createHash("sha256").update(bytes).digest("hex"),
          });
        } catch (error) {
          reject(error);
        }
      });

      outgoing.once("error", error => {
        const code = (error as NodeJS.ErrnoException).code;
        const aborted = code === "ABORT_ERR" || controller.signal.aborted;
        reject(egressError(
          "EGRESS_UNAVAILABLE",
          aborted
            ? `the bound route did not deliver a response within ${request.timeoutMs}ms.`
            : `the bound route failed: ${sanitize(error.message)}`,
        ));
      });

      if (request.body !== undefined) outgoing.write(request.body);
      outgoing.end();
    });

    return {
      response,
      receipt: {
        profileId: binding.profileId,
        profileFingerprint: binding.profileFingerprint,
        route: binding.route,
        dnsPolicy: binding.dnsPolicy,
        directFallback: false,
        authenticated: credential !== null,
      },
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}
