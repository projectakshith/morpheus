import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { executeUplinkSearch } from "../uplink/search";
import { decodeHtmlEntities } from "../uplink/parser";
import type { EvidenceCaptureInput } from "./evidenceStore";
import type { ResearchAdapters, ResearchSearchResult } from "./runner";

export interface PublicWebOptions {
  search?: (query: string, maxResults: number, signal?: AbortSignal) => Promise<readonly ResearchSearchResult[]>;
  timeoutMs?: number;
  maxRedirects?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_SEARCH_RESULTS = 10;

/** Live public-web adapters. Reads resolve and pin each hop to a globally routable IP. */
export function createPublicWebResearchAdapters(options: PublicWebOptions = {}): Pick<ResearchAdapters, "search" | "read"> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? 4;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) throw new RangeError("timeoutMs must be between 1 and 120000");
  if (!Number.isSafeInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 8) throw new RangeError("maxRedirects must be between 0 and 8");

  return {
    async search(query, maxResults, signal) {
      const bounded = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Math.floor(maxResults)));
      const search = options.search ?? (async (q: string, n: number, s?: AbortSignal) => {
        const response = await executeUplinkSearch(q, n, s);
        return response.results.map(({ url, title }) => ({ url, title }));
      });
      const results = await withDeadline(timeoutMs, signal, (s) => search(query.slice(0, 4096), bounded, s));
      return results.slice(0, bounded).map((item) => ({ url: validatePublicUrl(item.url).href, ...(item.title ? { title: item.title.slice(0, 2048) } : {}) }));
    },
    async read(result, maxBytes, signal) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes must be a positive safe integer");
      const requestedUrl = validatePublicUrl(result.url).href;
      const response = await withDeadline(timeoutMs, signal, (s) => getPublicUrl(requestedUrl, 1_048_576, maxRedirects, s));
      const mimeType = response.contentType.split(";")[0].trim().toLowerCase() || "application/octet-stream";
      if (!["text/html", "application/xhtml+xml", "text/plain"].includes(mimeType)) {
        throw new Error(`unsupported public page content type: ${mimeType}`);
      }
      const decoded = response.body.toString("utf8");
      const extracted = mimeType === "text/html" || mimeType === "application/xhtml+xml" ? htmlToText(decoded) : decoded;
      const content = truncateUtf8(extracted, maxBytes);
      if (!content.trim()) throw new Error("public page contained no readable text");
      return {
        requestedUrl,
        finalUrl: response.finalUrl,
        retrievedAt: new Date().toISOString(),
        title: result.title?.slice(0, 2048) || extractTitle(decoded) || new URL(response.finalUrl).hostname,
        mimeType,
        extractionMethod: mimeType.includes("html") ? (Buffer.byteLength(extracted, "utf8") > maxBytes ? "public-html-text-truncated" : "public-html-text") : (Buffer.byteLength(extracted, "utf8") > maxBytes ? "public-text-truncated" : "public-text"),
        content,
      } satisfies EvidenceCaptureInput;
    },
  };
}

async function withDeadline<T>(timeoutMs: number, parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (parent?.aborted) throw new Error("public web request cancelled");
  const controller = new AbortController();
  const abort = () => controller.abort();
  parent?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new Error(parent?.aborted ? "public web request cancelled" : `public web request timed out after ${timeoutMs}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
  }
}

function validatePublicUrl(raw: string): URL {
  if (typeof raw !== "string" || raw.length > 4096) throw new TypeError("URL must be a string of at most 4096 characters");
  const url = new URL(raw);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) throw new TypeError("only credential-free HTTP(S) URLs are allowed");
  if (url.port && !["80", "443"].includes(url.port)) throw new TypeError("only public web ports 80 and 443 are allowed");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) {
    if (!isGloballyRoutable(hostname)) throw new TypeError("URL host is not globally routable");
  }
  return url;
}

function isGloballyRoutable(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const octets = ip.split(".").map(Number);
    const [a, b] = octets;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51) || (a === 203 && b === 0));
  }
  if (family === 6) {
    const groups = expandIpv6(ip);
    if (!groups) return false;
    const first = groups[0];
    const second = groups[1];
    // Ordinary global unicast is 2000::/3. Deny IETF special-use space,
    // documentation, benchmarking and 6to4 regardless of textual spelling.
    return first >= 0x2000 && first <= 0x3fff && !(first === 0x2001 && (second <= 0x01ff || second === 0x0db8)) && first !== 0x2002;
  }
  return false;
}

function expandIpv6(ip: string): number[] | undefined {
  const normalized = ip.toLowerCase();
  if (normalized.includes(".")) return undefined; // includes IPv4-mapped and embedded forms
  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return undefined;
  const groups = [...left, ...Array(missing).fill("0"), ...right].map((part) => Number.parseInt(part, 16));
  return groups.length === 8 && groups.every((part) => Number.isInteger(part) && part >= 0 && part <= 0xffff) ? groups : undefined;
}

async function getPublicUrl(initialUrl: string, maxBytes: number, maxRedirects: number, signal: AbortSignal): Promise<{ body: Buffer; contentType: string; finalUrl: string }> {
  let current = initialUrl;
  for (let hop = 0; ; hop++) {
    if (signal.aborted) throw new Error("public web request cancelled");
    const url = validatePublicUrl(current);
    const response = await requestPinned(url, maxBytes, signal);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (hop >= maxRedirects) throw new Error("public page exceeded redirect limit");
      const location = response.location;
      if (!location) throw new Error("public page redirect omitted Location");
      current = validatePublicUrl(new URL(location, url).href).href;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`public page returned HTTP ${response.status}`);
    return { body: response.body, contentType: response.contentType, finalUrl: url.href };
  }
}

function requestPinned(url: URL, maxBytes: number, signal: AbortSignal): Promise<{ status: number; location?: string; body: Buffer; contentType: string }> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
    const opts: RequestOptions & { autoSelectFamily: boolean } = {
      method: "GET", agent: false, autoSelectFamily: false,
      headers: { "user-agent": "MorpheusResearch/1.0", accept: "text/html,application/xhtml+xml,text/plain" },
      signal,
      lookup: (hostname, _options, callback) => {
        void lookup(hostname, { all: true, verbatim: true }).then((addresses) => {
          const address = addresses.find(({ address }) => isGloballyRoutable(address));
          if (!address) return callback(new Error("host did not resolve to a globally routable address"), "0.0.0.0", 4);
          callback(null, address.address, address.family);
        }, (error: Error) => callback(error, "0.0.0.0", 4));
      },
    };
    const req = transport(url, opts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
        resolve({ status: res.statusCode ?? 0, location: res.headers.location, body: Buffer.alloc(0), contentType: String(res.headers["content-type"] ?? "text/plain") });
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > maxBytes) { req.destroy(new Error(`public page exceeded ${maxBytes} byte limit`)); return; }
        chunks.push(bytes);
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, body: Buffer.concat(chunks), contentType: String(res.headers["content-type"] ?? "text/plain") }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(html.replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " "))
    .replace(/[^\S\r\n]+/g, " ").replace(/\n\s+/g, "\n").trim();
}

function extractTitle(html: string): string | undefined {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  return match?.[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 2048) || undefined;
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let output = "";
  let size = 0;
  for (const character of value) {
    const characterSize = Buffer.byteLength(character, "utf8");
    if (size + characterSize > maxBytes) break;
    output += character;
    size += characterSize;
  }
  return output;
}
