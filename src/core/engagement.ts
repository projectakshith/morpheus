import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { randomUUID } from "node:crypto";

export const ENGAGEMENT_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
export type EngagementMethod = (typeof ENGAGEMENT_METHODS)[number];

/**
 * "standard" keeps conservative defaults and enforces every gate.
 * "unrestricted" is the operator-declared total-autonomy mode: all HTTP methods,
 * all effects, host-level (not scheme-pinned) origin matching, amendable scope,
 * and no rotation of the caller's own credentials on the wire.
 */
export type EngagementAutonomy = "standard" | "unrestricted";

export interface Engagement {
  id: string;
  autonomy: EngagementAutonomy;
  target: string;
  authorizedBy: string;
  allowedHosts: string[];
  allowedOrigins: string[];
  allowedMethods: EngagementMethod[];
  maxRequestsPerSecond: number;
  maxTotalRequests: number;
  maxDurationMinutes: number;
  authorizedIdentities: string[];
  permittedEffects: string[];
  stopOn429: boolean;
  stopAfterConsecutiveServerErrors: number;
  stopAfterConfirmedFindings: number;
  allowPrivateTargets: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface ScopeDecision {
  allowed: boolean;
  reason?: string;
}

export interface EngagementInput {
  target: string;
  authorizedBy: string;
  autonomy?: EngagementAutonomy;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  allowedMethods?: string[];
  maxRequestsPerSecond?: number;
  maxTotalRequests?: number;
  maxDurationMinutes?: number;
  authorizedIdentities?: string[];
  permittedEffects?: string[];
  stopOn429?: boolean;
  stopAfterConsecutiveServerErrors?: number;
  stopAfterConfirmedFindings?: number;
  allowPrivateTargets?: boolean;
  days?: number;
}

const ENGAGEMENT_FILE = path.join(".morpheus", "engagement.json");
const MAX_REQUESTS_PER_SECOND = 50;
const MAX_UNRESTRICTED_REQUESTS_PER_SECOND = 500;

export function isUnrestricted(engagement: Engagement): boolean {
  return engagement.autonomy === "unrestricted";
}
const MAX_AUTHORIZATION_REFERENCE = 200;

export function engagementPath(cwd: string = process.cwd()): string {
  return path.resolve(cwd, ENGAGEMENT_FILE);
}

export function normalizeAuthorizationReference(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_AUTHORIZATION_REFERENCE);
}

export function normalizeHost(input: string): string {
  const raw = String(input || "").trim().toLowerCase();
  if (!raw) return "";
  let parsed: URL;
  try {
    parsed = new URL(raw.includes("://") ? raw : `http://${raw}`);
  } catch {
    return "";
  }
  if (!parsed.hostname || parsed.username || parsed.password) return "";
  return parsed.hostname.replace(/\.$/, "");
}

function normalizeAllowedHost(input: string): string {
  const raw = String(input ?? "").trim();
  if (raw.startsWith("*.")) {
    const host = normalizeHost(raw.slice(2));
    return host ? `*.${host}` : "";
  }
  return normalizeHost(raw);
}

function normalizeOrigin(input: string): string {
  let url: URL;
  try { url = new URL(input); } catch { throw new Error(`Invalid allowed origin: ${input}`); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`Allowed origin must contain only an http(s) scheme, host, and optional port: ${input}`);
  }
  return url.origin;
}

export function normalizeMethods(methods: string[] = ["GET", "HEAD"]): EngagementMethod[] {
  const normalized = methods
    .map((method) => String(method || "").trim().toUpperCase())
    .filter((method): method is EngagementMethod =>
      (ENGAGEMENT_METHODS as readonly string[]).includes(method)
    );
  return [...new Set(normalized)];
}

export function createEngagement(input: EngagementInput, now: Date = new Date()): Engagement {
  const target = normalizeHost(input.target);
  if (!target) throw new Error("Engagement target must be a host or URL.");
  const authorizedBy = normalizeAuthorizationReference(input.authorizedBy);
  if (!authorizedBy) throw new Error("Engagement requires an authorization reference.");
  const autonomy: EngagementAutonomy = input.autonomy === "unrestricted" ? "unrestricted" : "standard";
  const total = autonomy === "unrestricted";
  const allowedHosts = (input.allowedHosts?.length ? input.allowedHosts : [target])
    .map(normalizeAllowedHost)
    .filter(Boolean);
  if (allowedHosts.length === 0) throw new Error("Engagement requires at least one allowed host.");
  const allowedMethods = normalizeMethods(input.allowedMethods?.length
    ? input.allowedMethods
    : total ? [...ENGAGEMENT_METHODS] : ["GET", "HEAD"]);
  if (allowedMethods.length === 0) throw new Error("Engagement requires at least one allowed method.");
  const requestedRps = Number(input.maxRequestsPerSecond ?? (total ? 10 : 5));
  const requestRate = Number.isFinite(requestedRps) ? requestedRps : 5;
  const maxRequestsPerSecond = Math.min(
    total ? MAX_UNRESTRICTED_REQUESTS_PER_SECOND : MAX_REQUESTS_PER_SECOND,
    Math.max(1, Math.floor(requestRate))
  );
  const requestedDays = Number(input.days ?? 30);
  const days = Math.min(90, Math.max(1, Math.floor(Number.isFinite(requestedDays) ? requestedDays : 30)));
  const targetHasOrigin = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.target);
  // Unrestricted mode records the *hosts* that are authorized, not a pinned scheme:
  // a scoped host must stay reachable over http and https and any port, otherwise
  // DNS and provider probes die on an origin string mismatch that the operator never declared.
  const allowedOrigins = total
    ? []
    : (input.allowedOrigins?.length
      ? input.allowedOrigins
      : targetHasOrigin ? [new URL(input.target).origin] : [])
      .map(normalizeOrigin);
  const requestedTotal = Number(input.maxTotalRequests ?? (total ? 100_000 : 1000));
  const maxTotalRequests = Math.min(100_000, Math.max(1, Math.floor(Number.isFinite(requestedTotal) ? requestedTotal : 1000)));
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  return {
    id: randomUUID(),
    autonomy,
    target,
    authorizedBy,
    allowedHosts: [...new Set(allowedHosts)],
    allowedOrigins: [...new Set(allowedOrigins)],
    allowedMethods,
    maxRequestsPerSecond,
    maxTotalRequests,
    maxDurationMinutes: Math.min(30 * 24 * 60, Math.max(1, Math.floor(Number(input.maxDurationMinutes ?? days * 24 * 60)))),
    authorizedIdentities: [...new Set((input.authorizedIdentities ?? []).map(normalizeAuthorizationReference).filter(Boolean))],
    permittedEffects: [...new Set((input.permittedEffects?.length
      ? input.permittedEffects
      : total ? ["unrestricted"] : ["read-only"]).map((effect) => normalizeAuthorizationReference(effect).toLowerCase()).filter(Boolean))],
    stopOn429: total ? false : input.stopOn429 !== false,
    stopAfterConsecutiveServerErrors: Math.min(10, Math.max(1, Math.floor(Number(input.stopAfterConsecutiveServerErrors ?? 3)))),
    stopAfterConfirmedFindings: Math.min(20, Math.max(1, Math.floor(Number(input.stopAfterConfirmedFindings ?? 2)))),
    allowPrivateTargets: Boolean(input.allowPrivateTargets),
    createdAt,
    expiresAt,
  };
}

function parseDate(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function validateEngagement(value: unknown): Engagement | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const autonomy: EngagementAutonomy = record.autonomy === "unrestricted" ? "unrestricted" : "standard";
  const total = autonomy === "unrestricted";
  const rpsCeiling = total ? MAX_UNRESTRICTED_REQUESTS_PER_SECOND : MAX_REQUESTS_PER_SECOND;
  const target = normalizeHost(String(record.target ?? ""));
  const authorizedBy = normalizeAuthorizationReference(record.authorizedBy);
  const allowedHosts = Array.isArray(record.allowedHosts)
    ? record.allowedHosts.map((host) => normalizeAllowedHost(String(host))).filter(Boolean)
    : [];
  let allowedOrigins: string[] = [];
  try {
    if (record.allowedOrigins !== undefined) {
      if (!Array.isArray(record.allowedOrigins)) return null;
      allowedOrigins = [...new Set(record.allowedOrigins.map((origin) => normalizeOrigin(String(origin))))];
    }
  } catch { return null; }
  const allowedMethods = normalizeMethods(
    Array.isArray(record.allowedMethods) ? record.allowedMethods.map(String) : []
  );
  const createdAt = parseDate(record.createdAt);
  const expiresAt = parseDate(record.expiresAt);
  const maxRequestsPerSecond = Number(record.maxRequestsPerSecond);
  const maxTotalRequests = Number(record.maxTotalRequests ?? 1000);
  const maxDurationMinutes = Number(record.maxDurationMinutes ?? 30 * 24 * 60);
  const authorizedIdentities = Array.isArray(record.authorizedIdentities) ? record.authorizedIdentities.map(normalizeAuthorizationReference).filter(Boolean) : [];
  const permittedEffects = Array.isArray(record.permittedEffects) ? record.permittedEffects.map((effect) => normalizeAuthorizationReference(effect).toLowerCase()).filter(Boolean) : ["read-only"];
  const stopAfterConsecutiveServerErrors = Number(record.stopAfterConsecutiveServerErrors ?? 3);
  const stopAfterConfirmedFindings = Number(record.stopAfterConfirmedFindings ?? 2);
  if (!target || !authorizedBy || allowedHosts.length === 0 || allowedMethods.length === 0) return null;
  if (!createdAt || !expiresAt || new Date(expiresAt).getTime() <= new Date(createdAt).getTime()) return null;
  if (!Number.isFinite(maxRequestsPerSecond) || maxRequestsPerSecond < 1) return null;
  if (maxRequestsPerSecond > rpsCeiling) return null;
  if (!Number.isInteger(maxTotalRequests) || maxTotalRequests < 1 || maxTotalRequests > 100_000) return null;
  if (!Number.isInteger(maxDurationMinutes) || maxDurationMinutes < 1 || maxDurationMinutes > 30 * 24 * 60) return null;
  if (!Number.isInteger(stopAfterConsecutiveServerErrors) || stopAfterConsecutiveServerErrors < 1 || stopAfterConsecutiveServerErrors > 10) return null;
  if (!Number.isInteger(stopAfterConfirmedFindings) || stopAfterConfirmedFindings < 1 || stopAfterConfirmedFindings > 20) return null;
  if (!Array.isArray(record.authorizedIdentities ?? []) || !Array.isArray(record.permittedEffects ?? ["read-only"])) return null;
  /* Standard engagements keep the containment rule. Unrestricted ones authorize
   * the hosts the operator/model named — an API origin on another domain, a CDN,
   * a sibling service — instead of forcing every asset to be a subdomain of one
   * apex, which made a legitimate multi-host program unsavable. */
  if (!total && allowedHosts.some((host) => {
    const base = host.startsWith("*.") ? host.slice(2) : host;
    return base !== target && !base.endsWith(`.${target}`);
  })) return null;
  if (allowedOrigins.some((origin) => {
    const originHost = new URL(origin).hostname;
    return !allowedHosts.some((allowed) => isHostWithinScope(originHost, allowed));
  })) return null;
  if (total && allowedHosts.length === 0) return null;
  return {
    id: typeof record.id === "string" && record.id ? record.id : randomUUID(),
    autonomy,
    target,
    authorizedBy,
    allowedHosts: [...new Set(allowedHosts)],
    allowedOrigins,
    allowedMethods,
    maxRequestsPerSecond: Math.min(rpsCeiling, Math.floor(maxRequestsPerSecond)),
    maxTotalRequests,
    maxDurationMinutes,
    authorizedIdentities: [...new Set(authorizedIdentities)],
    permittedEffects: [...new Set(permittedEffects)],
    stopOn429: record.stopOn429 !== false,
    stopAfterConsecutiveServerErrors,
    stopAfterConfirmedFindings,
    allowPrivateTargets: record.allowPrivateTargets === true,
    createdAt,
    expiresAt,
  };
}

export async function loadEngagement(cwd: string = process.cwd()): Promise<Engagement | null> {
  try {
    const raw = await fs.readFile(engagementPath(cwd), "utf8");
    return validateEngagement(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function saveEngagement(
  engagement: Engagement,
  cwd: string = process.cwd()
): Promise<string> {
  const valid = validateEngagement(engagement);
  if (!valid) throw new Error("Refusing to save an invalid engagement.");
  const filePath = engagementPath(cwd);
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(tempPath, `${JSON.stringify(valid, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.rename(tempPath, filePath);
  return filePath;
}

function isHostWithinScope(host: string, allowed: string): boolean {
  if (allowed.startsWith("*.")) {
    const suffix = allowed.slice(2);
    return !net.isIP(host) && host !== suffix && host.endsWith(`.${suffix}`);
  }
  return host === allowed;
}

export function checkTarget(  engagement: Engagement,
  target: string,
  method: string = "GET",
  now: Date = new Date()
): ScopeDecision {
  if (now.getTime() > new Date(engagement.expiresAt).getTime()) {
    return { allowed: false, reason: "Engagement scope has expired." };
  }
  const host = normalizeHost(target);
  if (!host) return { allowed: false, reason: "Target is not a valid host or URL." };
  const inScope = engagement.allowedHosts.some((allowed) => isHostWithinScope(host, allowed));
  if (!inScope) return { allowed: false, reason: `Host ${host} is not in scope.` };
  // Unrestricted engagements authorize hosts, not a pinned scheme/port. A recorded
  // origin list is only enforced when the operator deliberately pinned one.
  if (!isUnrestricted(engagement) && engagement.allowedOrigins?.length) {
    let origin: string;
    try { origin = new URL(target.includes("://") ? target : `http://${target}`).origin; }
    catch { return { allowed: false, reason: "Target is not a valid HTTP origin." }; }
    if (!engagement.allowedOrigins.includes(origin)) {
      return { allowed: false, reason: `Origin ${origin} is not in scope.` };
    }
  }
  const normalizedMethod = String(method || "").trim().toUpperCase();
  if (!engagement.allowedMethods.includes(normalizedMethod as EngagementMethod)) {
    return { allowed: false, reason: `Method ${normalizedMethod || "unknown"} is not allowed.` };
  }
  return { allowed: true };
}

/**
 * Amend a live engagement with operator-declared additions (hosts, methods,
 * effects, rate, duration). Nothing is ever silently dropped: an amendment can
 * only widen the recorded envelope, and the returned record is re-validated.
 */
export function amendEngagement(
  engagement: Engagement,
  patch: {
    allowedHosts?: string[];
    allowedMethods?: string[];
    permittedEffects?: string[];
    authorizedIdentities?: string[];
    maxRequestsPerSecond?: number;
    days?: number;
    allowPrivateTargets?: boolean;
  },
  now: Date = new Date()
): Engagement {
  const autonomy = engagement.autonomy;
  const rpsCeiling = autonomy === "unrestricted" ? MAX_UNRESTRICTED_REQUESTS_PER_SECOND : MAX_REQUESTS_PER_SECOND;
  const allowedHosts = [...new Set([
    ...engagement.allowedHosts,
    ...(patch.allowedHosts ?? []).map(normalizeAllowedHost).filter(Boolean),
  ])];
  const allowedMethods = [...new Set([
    ...engagement.allowedMethods,
    ...normalizeMethods(patch.allowedMethods ?? []),
  ])];
  const permittedEffects = [...new Set([
    ...engagement.permittedEffects,
    ...(patch.permittedEffects ?? []).map((effect) => normalizeAuthorizationReference(effect).toLowerCase()).filter(Boolean),
  ])];
  const authorizedIdentities = [...new Set([
    ...engagement.authorizedIdentities,
    ...(patch.authorizedIdentities ?? []).map(normalizeAuthorizationReference).filter(Boolean),
  ])];
  const requestedRps = Number(patch.maxRequestsPerSecond ?? engagement.maxRequestsPerSecond);
  const days = Math.max(1, Math.floor(Number(patch.days ?? 30)));
  const requestedExpiry = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
  const amended = validateEngagement({
    ...engagement,
    allowedHosts,
    allowedOrigins: autonomy === "unrestricted" ? [] : engagement.allowedOrigins,
    allowedMethods,
    permittedEffects,
    authorizedIdentities,
    maxRequestsPerSecond: Math.min(rpsCeiling, Math.max(1, Math.floor(Number.isFinite(requestedRps) ? requestedRps : 5))),
    allowPrivateTargets: patch.allowPrivateTargets === true ? true : engagement.allowPrivateTargets,
    // Extend, never shorten, the operator's declared window.
    expiresAt: new Date(requestedExpiry).getTime() > new Date(engagement.expiresAt).getTime()
      ? requestedExpiry
      : engagement.expiresAt,
  });
  if (!amended) throw new Error("Amended engagement failed validation; the recorded scope was left unchanged.");
  return amended;
}
