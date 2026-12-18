import fs from "node:fs/promises";
import path from "node:path";

/**
 * Per-engagement cookie jar.
 *
 * Without this, no authenticated flow can be exercised: http_probe issued each
 * request from a cold state, so a login succeeded and the very next call was
 * anonymous again. Cookies are scoped to the exact host that set them, never
 * sent to a different host, and persisted under the engagement workspace so a
 * session survives the run.
 */
export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresAt?: number;
  secure: boolean;
  httpOnly: boolean;
  hostOnly: boolean;
}

const jars = new Map<string, StoredCookie[]>();

function jarKey(engagementId: string): string {
  return engagementId;
}

function domainMatches(cookie: StoredCookie, host: string): boolean {
  const normalized = host.toLowerCase();
  if (cookie.hostOnly) return normalized === cookie.domain;
  return normalized === cookie.domain || normalized.endsWith(`.${cookie.domain}`);
}

function parseSetCookie(header: string, host: string): StoredCookie | null {
  const parts = header.split(";").map((part) => part.trim());
  const pair = parts.shift();
  if (!pair) return null;
  const index = pair.indexOf("=");
  if (index <= 0) return null;
  const name = pair.slice(0, index).trim();
  const value = pair.slice(index + 1).trim();
  if (!name) return null;
  let domain = host.toLowerCase();
  let hostOnly = true;
  let cookiePath = "/";
  let expiresAt: number | undefined;
  let secure = false;
  let httpOnly = false;
  for (const attribute of parts) {
    const separator = attribute.indexOf("=");
    const key = (separator === -1 ? attribute : attribute.slice(0, separator)).trim().toLowerCase();
    const raw = separator === -1 ? "" : attribute.slice(separator + 1).trim();
    if (key === "domain" && raw) {
      domain = raw.replace(/^\./, "").toLowerCase();
      hostOnly = false;
    } else if (key === "path" && raw) {
      cookiePath = raw.startsWith("/") ? raw : `/${raw}`;
    } else if (key === "expires") {
      const time = Date.parse(raw);
      if (Number.isFinite(time)) expiresAt = time;
    } else if (key === "max-age") {
      const seconds = Number(raw);
      if (Number.isFinite(seconds)) expiresAt = Date.now() + seconds * 1000;
    } else if (key === "secure") {
      secure = true;
    } else if (key === "httponly") {
      httpOnly = true;
    }
  }
  if (!domainMatches({ name, value, domain, path: cookiePath, secure, httpOnly, hostOnly, expiresAt }, host)) {
    return null;
  }
  return { name, value, domain, path: cookiePath, secure, httpOnly, hostOnly, ...(expiresAt ? { expiresAt } : {}) };
}

function store(engagementId: string, cookie: StoredCookie): void {
  const key = jarKey(engagementId);
  const existing = jars.get(key) ?? [];
  const now = Date.now();
  const kept = existing.filter((item) =>
    !(item.name === cookie.name && item.domain === cookie.domain && item.path === cookie.path) &&
    (!item.expiresAt || item.expiresAt > now),
  );
  kept.push(cookie);
  jars.set(key, kept);
}

/** Record every Set-Cookie header from a response. */
export function rememberSetCookies(engagementId: string, url: string, values: string[]): void {
  if (values.length === 0) return;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  for (const value of values) {
    // A single header may carry several cookies, comma-separated, but only when
    // no Expires attribute follows the comma.
    const chunks = value.split(/,(?=\s*[^;,=]+=[^;,]*)/g);
    for (const chunk of chunks) {
      const cookie = parseSetCookie(chunk, host);
      if (cookie) store(engagementId, cookie);
    }
  }
}

/** Cookie header value for a request, or null when the jar holds nothing for this host. */
export function cookieHeaderFor(engagementId: string, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const now = Date.now();
  const relevant = (jars.get(jarKey(engagementId)) ?? []).filter((cookie) =>
    domainMatches(cookie, host) &&
    (!cookie.expiresAt || cookie.expiresAt > now) &&
    (!cookie.secure || parsed.protocol === "https:") &&
    (parsed.pathname === cookie.path || parsed.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`) || cookie.path === "/"),
  );
  if (relevant.length === 0) return null;
  return relevant.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
}

export function listCookies(engagementId: string): StoredCookie[] {
  return [...(jars.get(jarKey(engagementId)) ?? [])];
}

export function clearCookieJar(engagementId: string): void {
  jars.delete(jarKey(engagementId));
}

export async function persistCookieJar(engagementId: string, workspaceDir: string): Promise<string> {
  const target = path.join(workspaceDir, "workspace", "state", "cookies.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify({ schemaVersion: 1, engagementId, cookies: listCookies(engagementId) }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return target;
}

/** Browser-grade request defaults so an edge/WAF does not answer every probe with one blanket 403. */
export const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent": BROWSER_USER_AGENT,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-User": "?1",
  "Sec-Fetch-Dest": "document",
  "Upgrade-Insecure-Requests": "1",
};
