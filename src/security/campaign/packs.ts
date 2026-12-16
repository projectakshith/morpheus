import { readFileSync } from "node:fs";
import type { FingerprintFact } from "./types";

/**
 * Fingerprint → context pack mapper.
 *
 * The fingerprint is the index key. Instead of loading every domain guide and
 * tool in advance, observed stack facts (server header, framework, cookie
 * names, body markers, WAF) select a small set of packs: which guides to load,
 * which products to look up for CVEs, which tools the matched stage may add,
 * and which tests the model should consider. The mapping is data
 * (`src/security/knowledge/fingerprints.json`), validated by a test so it
 * cannot drift from the real guide and tool catalogues.
 */

export interface PackCondition {
  fact: FingerprintFact["key"];
  equals?: string;
  contains?: string;
}

export interface FingerprintPack {
  id: string;
  match: { any: PackCondition[] };
  confidence: "low" | "medium" | "high";
  guides: string[];
  lookup: string[];
  tools: string[];
  tests: string[];
}

export interface FingerprintKnowledgeBase {
  version: number;
  packs: FingerprintPack[];
}

const DEFAULT_URL = new URL("../knowledge/fingerprints.json", import.meta.url);
const cache = new Map<string, FingerprintKnowledgeBase>();

export function loadFingerprintKnowledge(fileUrl: URL = DEFAULT_URL): FingerprintKnowledgeBase {
  const key = fileUrl.href;
  const cached = cache.get(key);
  if (cached) return cached;
  const parsed = JSON.parse(readFileSync(fileUrl, "utf8")) as FingerprintKnowledgeBase;
  cache.set(key, parsed);
  return parsed;
}

export function packMatches(pack: FingerprintPack, facts: readonly FingerprintFact[]): boolean {
  return pack.match.any.some((condition) => {
    const wantedEqual = condition.equals?.trim().toLowerCase();
    const wantedContains = condition.contains?.trim().toLowerCase();
    if (!wantedEqual && !wantedContains) return false;
    return facts.some((fact) => {
      if (fact.key !== condition.fact) return false;
      const value = fact.value.trim().toLowerCase();
      if (wantedEqual !== undefined) return value === wantedEqual;
      return value.includes(wantedContains!);
    });
  });
}

export function matchPacks(
  facts: readonly FingerprintFact[],
  knowledge: FingerprintKnowledgeBase = loadFingerprintKnowledge()
): FingerprintPack[] {
  if (facts.length === 0) return [];
  return knowledge.packs.filter((pack) => packMatches(pack, facts));
}

export interface PackContext {
  packIds: string[];
  confidence: "none" | "low" | "medium" | "high";
  guides: string[];
  lookup: string[];
  tools: string[];
  tests: string[];
}

const CONFIDENCE_RANK = { none: 0, low: 1, medium: 2, high: 3 } as const;

export function buildPackContext(
  facts: readonly FingerprintFact[],
  knowledge: FingerprintKnowledgeBase = loadFingerprintKnowledge()
): PackContext {
  const packs = matchPacks(facts, knowledge);
  const guides = new Set<string>();
  const lookup = new Set<string>();
  const tools = new Set<string>();
  const tests = new Set<string>();
  let confidence: PackContext["confidence"] = "none";
  for (const pack of packs) {
    pack.guides.forEach((guide) => guides.add(guide));
    pack.lookup.forEach((product) => lookup.add(product));
    pack.tools.forEach((tool) => tools.add(tool));
    pack.tests.forEach((test) => tests.add(test));
    if (CONFIDENCE_RANK[pack.confidence] > CONFIDENCE_RANK[confidence]) confidence = pack.confidence;
  }
  return {
    packIds: packs.map((pack) => pack.id),
    confidence,
    guides: [...guides],
    lookup: [...lookup],
    tools: [...tools],
    tests: [...tests],
  };
}

/* ------------------------------------------------------------------ */
/* Fact extraction                                                     */
/* ------------------------------------------------------------------ */

const KNOWN_COOKIE_NAMES = new Set(["connect.sid", "csrftoken", "jsessionid", "phpsessid", "asp.net_sessionid"]);
const BODY_MARKERS: Array<{ needle: string; key: FingerprintFact["key"]; confidence: FingerprintFact["confidence"] }> = [
  { needle: "__NEXT_DATA__", key: "body", confidence: "high" },
  { needle: "Whitelabel Error Page", key: "body", confidence: "high" },
  { needle: "169.254.169.254", key: "body", confidence: "high" },
  { needle: "graphql", key: "body", confidence: "medium" },
  { needle: "bearer", key: "body", confidence: "low" },
  { needle: "oauth", key: "body", confidence: "low" },
];

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value.join("; ");
  return value ?? "";
}

function knownCookieName(rawName: string): string | null {
  const lower = rawName.trim().toLowerCase();
  if (KNOWN_COOKIE_NAMES.has(lower)) return lower;
  if (/jwt|token|session/.test(lower)) return lower;
  return null;
}

/** Derive fingerprint facts from one HTTP response observation (headers + selected body markers). */
export function fingerprintFactsFromObservation(observation: {
  headers?: Record<string, string | string[] | undefined>;
  body?: string;
  setCookieNames?: string[];
  source?: string;
}): FingerprintFact[] {
  const source = observation.source ?? "http_probe";
  const facts: FingerprintFact[] = [];
  const seen = new Set<string>();
  const push = (fact: FingerprintFact) => {
    const key = `${fact.key}\u0000${fact.value.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    facts.push(fact);
  };

  let headers = observation.headers ?? {};
  // Normalize to lowercase keys so header lookup is case-insensitive.
  headers = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  for (const [name, rawValue] of Object.entries(headers)) {
    const value = headerValue(rawValue).trim();
    if (!value) continue;
    if (name === "server") {
      push({ key: "server", value: value.slice(0, 120), source, confidence: "high" });
      continue;
    }
    if (name === "x-powered-by") {
      push({ key: "framework", value: value.slice(0, 80), source, confidence: "high" });
    }
    if (name === "cf-ray") {
      push({ key: "waf", value: "cloudflare", source, confidence: "high" });
    }
    push({ key: "header", value: `${name}: ${value}`.slice(0, 160), source, confidence: "medium" });
  }

  const cookieNames = [...(observation.setCookieNames ?? [])];
  const setCookie = headerValue(headers["set-cookie"]);
  if (setCookie) {
    for (const part of setCookie.split(/,(?=\s*[^;=]+=)/)) {
      const cookieName = part.split("=")[0]?.trim();
      if (cookieName) cookieNames.push(cookieName);
    }
  }
  for (const rawName of cookieNames) {
    const name = knownCookieName(rawName);
    if (name) push({ key: "cookie", value: name, source, confidence: "medium" });
  }

  const body = observation.body ?? "";
  if (body) {
    const lowerBody = body.toLowerCase();
    for (const marker of BODY_MARKERS) {
      if (lowerBody.includes(marker.needle.toLowerCase())) {
        push({ key: marker.key, value: marker.needle.toLowerCase(), source, confidence: marker.confidence });
      }
    }
  }
  return facts;
}
