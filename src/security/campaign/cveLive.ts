import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { VERIFIED_ADVISORIES } from "../../tools/cve";

/**
 * Live CVE lookup for the campaign, with an offline curated floor.
 *
 * Rules baked in here:
 *  - Exact version required. No product+version, no live query.
 *  - OSV (fast, ecosystem-aware) is used when an ecosystem is supplied; NVD is
 *    for host-level banners and only keeps records whose description mentions
 *    the exact version.
 *  - Results are cached on disk with a TTL and labelled with source + age.
 *  - A CVE hit is a lead, never a finding.
 *  - Lookup egress is intelligence traffic, not target traffic; it is not
 *    engagement-scoped and must be logged as a milestone by the caller.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface CveLead {
  cveId: string;
  summary: string;
  severity?: string;
  score?: number;
  source: "OSV" | "NVD" | "offline";
  fetchedAt: number;
  url?: string;
  aliases?: string[];
}

export interface CveQuery {
  component: string;
  version: string;
  /** OSV ecosystem: npm, PyPI, Maven, Go, ... Omit to query NVD host advisories. */
  ecosystem?: string;
}

export interface LiveCveOptions {
  fetchImpl?: FetchLike;
  /** Directory for the on-disk cache. */
  cacheDir?: string;
  now?: () => number;
  ttlMs?: number;
  maxResults?: number;
}

export interface CveLookupOutcome {
  results: CveLead[];
  source: "OSV" | "NVD";
  fetchedAt: number;
  cached: boolean;
  error?: string;
}

export const CVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_CVE_RESULTS = 10;
export const OSV_QUERY_URL = "https://api.osv.dev/v1/query";
export const NVD_QUERY_URL = "https://services.nvd.nist.gov/rest/json/cves/2.0";

function clean(value: unknown, limit: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
}

function parseVersion(value: string): number[] | null {
  const match = /^v?(\d+(?:\.\d+)*)/i.exec(value.trim());
  if (!match) return null;
  return match[1].split(".").map((part) => Number(part));
}

function compareVersions(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * True when `version` falls inside an advisory's `affectedVersions` spec.
 * Supports exact tokens (`2.4.49, 2.4.50`), `X to Y` ranges and `<`/`<=`/`>`/`>=`
 * bounds. A spec with no parseable constraint never matches — unknown means
 * "keep fingerprinting", not "probably vulnerable".
 */
export function versionMatchesSpec(spec: string, version: string): boolean {
  const target = parseVersion(version);
  if (!target) return false;
  const text = spec.trim();
  if (!text) return false;

  const rangePattern = /(\d+(?:\.\d+)+)\s*(?:to|–|—|-)\s*(\d+(?:\.\d+)+)/gi;
  const boundPattern = /(<=|>=|<|>)\s*v?(\d+(?:\.\d+)+)/g;
  for (const match of text.matchAll(rangePattern)) {
    const low = parseVersion(match[1]);
    const high = parseVersion(match[2]);
    if (low && high && compareVersions(target, low) >= 0 && compareVersions(target, high) <= 0) return true;
  }
  for (const match of text.matchAll(boundPattern)) {
    const bound = parseVersion(match[2]);
    if (!bound) continue;
    const cmp = compareVersions(target, bound);
    if (match[1] === "<" && cmp < 0) return true;
    if (match[1] === "<=" && cmp <= 0) return true;
    if (match[1] === ">" && cmp > 0) return true;
    if (match[1] === ">=" && cmp >= 0) return true;
  }
  // Exact version tokens only count when they are not part of a range or bound.
  const remainder = text.replace(rangePattern, " ").replace(boundPattern, " ");
  for (const token of remainder.split(/[\s,;()]+/)) {
    if (!/^v?\d+(?:\.\d+)*$/i.test(token)) continue;
    const parsed = parseVersion(token);
    if (parsed && compareVersions(parsed, target) === 0) return true;
  }
  return false;
}

/** Curated offline advisories for a component, matched on the exact version. */
export function offlineCveLeads(component: string, version: string, now: number = Date.now()): CveLead[] {
  const wantedComponent = component.trim().toLowerCase();
  if (!wantedComponent || !version.trim()) return [];
  return VERIFIED_ADVISORIES.filter((record) =>
    record.component.toLowerCase() === wantedComponent || record.component.toLowerCase().includes(wantedComponent)
  )
    .filter((record) => versionMatchesSpec(record.affectedVersions, version))
    .map((record) => ({
      cveId: record.cveId,
      summary: record.summary,
      severity: record.severity,
      score: record.cvss,
      source: "offline" as const,
      fetchedAt: now,
      url: record.sourceUrl,
    }));
}

function cacheFile(cacheDir: string, key: string): string {
  return path.join(cacheDir, `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
}

interface CacheRecord {
  key: string;
  source: "OSV" | "NVD";
  fetchedAt: number;
  results: CveLead[];
}

async function readCache(file: string, key: string): Promise<CacheRecord | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8")) as Partial<CacheRecord>;
    if (parsed.key !== key || !Array.isArray(parsed.results) || typeof parsed.fetchedAt !== "number") return null;
    if (parsed.source !== "OSV" && parsed.source !== "NVD") return null;
    return parsed as CacheRecord;
  } catch {
    return null;
  }
}

async function writeCache(file: string, record: CacheRecord): Promise<void> {
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Cache failure is non-fatal.
  }
}

function parseOsvVulns(
  payload: Record<string, unknown>,
  now: number,
  key: string,
  maxResults: number,
  rawLimit: number
): CacheRecord {
  const vulns = Array.isArray(payload.vulns) ? payload.vulns.slice(0, rawLimit) : [];
  const results: CveLead[] = [];
  for (const raw of vulns) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = clean(item.id, 40);
    if (!id) continue;
    const dbSeverity = (item.database_specific as { severity?: unknown } | undefined)?.severity;
    const severity = typeof dbSeverity === "string" ? clean(dbSeverity, 20) : undefined;
    const aliases = Array.isArray(item.aliases) ? item.aliases.filter((a): a is string => typeof a === "string").slice(0, 8) : undefined;
    results.push({
      cveId: id,
      summary: clean(item.summary ?? item.details ?? "", 300) || "No summary provided; inspect the advisory.",
      ...(severity ? { severity } : {}),
      source: "OSV",
      fetchedAt: now,
      url: `https://osv.dev/vulnerability/${id}`,
      ...(aliases?.length ? { aliases } : {}),
    });
  }
  return { key, source: "OSV", fetchedAt: now, results: results.slice(0, maxResults) };
}

const OSV_ECOSYSTEMS: Record<string, string> = {
  npm: "npm", node: "npm", nodejs: "npm",
  pypi: "PyPI", python: "PyPI", pip: "PyPI",
  maven: "Maven", java: "Maven",
  go: "Go", golang: "Go",
  rubygems: "RubyGems", ruby: "RubyGems",
  nuget: "NuGet", crates: "crates.io", rust: "crates.io",
  wordpress: "WordPress", php: "Packagist", composer: "Packagist",
};

export function normalizeEcosystem(ecosystem?: string): string | undefined {
  if (!ecosystem) return undefined;
  return OSV_ECOSYSTEMS[ecosystem.trim().toLowerCase()] ?? ecosystem.trim();
}

/**
 * Live lookup. OSV is used when an ecosystem is supplied, otherwise NVD for the
 * host banner. Throws only on invalid input; network failures return an
 * outcome with `error` (and stale cache results when present).
 */
export async function liveCveLookup(query: CveQuery, options: LiveCveOptions = {}): Promise<CveLookupOutcome> {
  const component = query.component.trim();
  const version = query.version.trim();
  if (!component) throw new Error("live CVE lookup requires a product/component name");
  if (!version) throw new Error("live CVE lookup requires an exact version; keep fingerprinting instead of guessing");
  const now = options.now?.() ?? Date.now();
  const ttlMs = options.ttlMs ?? CVE_CACHE_TTL_MS;
  const maxResults = options.maxResults ?? DEFAULT_MAX_CVE_RESULTS;
  const ecosystem = normalizeEcosystem(query.ecosystem);
  const source: "OSV" | "NVD" = ecosystem ? "OSV" : "NVD";
  const key = `${source}|${component.toLowerCase()}|${version}|${ecosystem ?? ""}`;
  const file = cacheFile(options.cacheDir ?? path.join(process.cwd(), ".morpheus", "cve-cache"), key);
  const stale = await readCache(file, key);
  if (stale && now - stale.fetchedAt < ttlMs) {
    return { results: stale.results, source, fetchedAt: stale.fetchedAt, cached: true };
  }

  const fetchImpl = options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined);
  if (!fetchImpl) {
    if (stale) return { results: stale.results, source, fetchedAt: stale.fetchedAt, cached: true, error: "fetch is unavailable; using stale cache" };
    return { results: [], source, fetchedAt: now, cached: false, error: "fetch is unavailable" };
  }

  try {
    let record: CacheRecord;
    const rawLimit = Math.max(maxResults * 2, 20);
    if (source === "OSV") {
      const response = await fetchImpl(OSV_QUERY_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ package: { name: component, ecosystem }, version }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error(`OSV HTTP ${response.status}`);
      const payload = (await response.json()) as Record<string, unknown>;
      record = parseOsvVulns(payload, now, key, maxResults, rawLimit);
    } else {
      const url = `${NVD_QUERY_URL}?keywordSearch=${encodeURIComponent(component)}&resultsPerPage=${rawLimit}`;
      const response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error(`NVD HTTP ${response.status}`);
      const payload = (await response.json()) as Record<string, unknown>;
      const vulnerabilities = Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities : [];
      const versionToken = version.replace(/^v/i, "");
      const results: CveLead[] = [];
      for (const entry of vulnerabilities) {
        if (!entry || typeof entry !== "object") continue;
        const cve = (entry as Record<string, unknown>).cve as Record<string, unknown> | undefined;
        const id = clean(cve?.id, 40);
        if (!cve || !id) continue;
        const descriptions = Array.isArray(cve.descriptions) ? cve.descriptions as Array<Record<string, unknown>> : [];
        const description = clean(descriptions.find((d) => d?.lang === "en")?.value ?? descriptions[0]?.value ?? "", 400);
        if (!new RegExp(`(^|[^0-9.])${versionToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^0-9.]|$)`).test(description)) continue;
        const metrics = (cve.metrics ?? {}) as Record<string, unknown>;
        const metricList = (metrics.cvssMetricV31 ?? metrics.cvssMetricV30 ?? metrics.cvssMetricV2 ?? []) as Array<Record<string, unknown>>;
        const cvssData = (metricList[0]?.cvssData ?? undefined) as Record<string, unknown> | undefined;
        const score = typeof cvssData?.baseScore === "number" ? cvssData.baseScore : undefined;
        const severity = typeof cvssData?.baseSeverity === "string"
          ? cvssData.baseSeverity.toLowerCase()
          : typeof metricList[0]?.baseSeverity === "string"
            ? String(metricList[0].baseSeverity).toLowerCase()
            : undefined;
        results.push({
          cveId: id,
          summary: description || "No description provided; inspect the advisory.",
          ...(severity ? { severity } : {}),
          ...(score !== undefined ? { score } : {}),
          source: "NVD",
          fetchedAt: now,
          url: `https://nvd.nist.gov/vuln/detail/${id}`,
        });
      }
      record = { key, source: "NVD", fetchedAt: now, results: results.slice(0, maxResults) };
    }
    await writeCache(file, record);
    return { results: record.results, source, fetchedAt: record.fetchedAt, cached: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (stale) return { results: stale.results, source, fetchedAt: stale.fetchedAt, cached: true, error: message };
    return { results: [], source, fetchedAt: now, cached: false, error: message };
  }
}

export function formatCveLeads(outcome: CveLookupOutcome, now: number = Date.now()): string {
  const age = Math.max(0, now - outcome.fetchedAt);
  const ageLabel = age < 3_600_000 ? `${Math.round(age / 60_000)}m` : `${Math.round(age / 3_600_000)}h`;
  const origin = outcome.cached ? `cache, fetched ${ageLabel} ago` : "live";
  const header = `CVE lookup via ${outcome.source} (${origin})${outcome.error ? ` — ${outcome.error}` : ""}: ${outcome.results.length} lead(s). Leads, not findings: confirm the exact version and test before reporting.`;
  if (outcome.results.length === 0) return header;
  const lines = outcome.results.map((lead) => {
    const sev = lead.severity ? ` [${lead.severity}${lead.score !== undefined ? ` ${lead.score}` : ""}]` : "";
    const aliases = lead.aliases?.length ? ` (aliases: ${lead.aliases.join(", ")})` : "";
    return `- ${lead.cveId}${sev}${aliases}: ${lead.summary}${lead.url ? ` — ${lead.url}` : ""}`;
  });
  return [header, ...lines].join("\n");
}
