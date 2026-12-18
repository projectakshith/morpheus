import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CVE_CACHE_TTL_MS,
  formatCveLeads,
  liveCveLookup,
  offlineCveLeads,
  versionMatchesSpec,
  type FetchLike,
} from "../src/security/campaign/cveLive";
import { createQueryCveTool } from "../src/tools/cve";

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-cve-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function jsonResponse(body: unknown): ReturnType<FetchLike> {
  return Promise.resolve({ ok: true, status: 200, json: async () => body });
}

test("version matching understands exact tokens, ranges and bounds but never guesses", () => {
  assert.equal(versionMatchesSpec("2.4.49, 2.4.50", "2.4.49"), true);
  assert.equal(versionMatchesSpec("2.4.49, 2.4.50", "2.4.51"), false);
  assert.equal(versionMatchesSpec("Spring Framework 5.3.0 to 5.3.17, 5.2.0 to 5.2.19", "5.3.10"), true);
  assert.equal(versionMatchesSpec("Spring Framework 5.3.0 to 5.3.17, 5.2.0 to 5.2.19", "5.3.18"), false);
  assert.equal(versionMatchesSpec("Spring Cloud Gateway < 3.1.1, < 3.0.7", "3.1.0"), true);
  assert.equal(versionMatchesSpec("Spring Cloud Gateway < 3.1.1, < 3.0.7", "3.1.1"), false);
  assert.equal(versionMatchesSpec("Multiple implementations (nginx, envoy, node)", "1.18.0"), false);
  assert.equal(versionMatchesSpec("2.4.49", "not-a-version"), false);
  assert.equal(versionMatchesSpec("", "2.4.49"), false);
});

test("offline curated leads require an exact version match", () => {
  const now = 1000;
  const hits = offlineCveLeads("apache", "2.4.49", now);
  assert.ok(hits.some((lead) => lead.cveId === "CVE-2021-41773" && lead.source === "offline"));
  assert.deepEqual(offlineCveLeads("apache", "2.4.51", now), []);
  assert.deepEqual(offlineCveLeads("", "2.4.49", now), []);
  assert.deepEqual(offlineCveLeads("log4j", "", now), []);
});

test("live lookup requires an exact component and version", async () => {
  await assert.rejects(liveCveLookup({ component: "", version: "1.0.0" }), /component name/);
  await assert.rejects(liveCveLookup({ component: "express", version: "" }), /exact version/);
});

test("OSV lookup maps results, writes cache, and serves cache within TTL", async () => {
  await withDir(async (dir) => {
    let calls = 0;
    let posted: { url: string; body: unknown } | undefined;
    const fetchImpl: FetchLike = (url, init) => {
      calls++;
      posted = { url, body: JSON.parse(String(init?.body ?? "{}")) };
      return jsonResponse({
        vulns: [
          { id: "GHSA-aaaa", summary: "Prototype pollution in qs", database_specific: { severity: "HIGH" }, aliases: ["CVE-2022-24999"] },
          { id: "GHSA-bbbb", details: "Open redirect in example" },
        ],
      });
    };
    const options = { fetchImpl, cacheDir: dir, now: () => 1_000_000, ttlMs: CVE_CACHE_TTL_MS, maxResults: 5 };
    const first = await liveCveLookup({ component: "express", version: "4.17.1", ecosystem: "node" }, options);
    assert.equal(calls, 1);
    assert.equal(first.cached, false);
    assert.equal(first.source, "OSV");
    assert.equal(first.results.length, 2);
    assert.equal(first.results[0].cveId, "GHSA-aaaa");
    assert.equal(first.results[0].severity, "HIGH");
    assert.deepEqual(first.results[0].aliases, ["CVE-2022-24999"]);
    assert.equal(posted?.url, "https://api.osv.dev/v1/query");
    assert.deepEqual(posted?.body, { package: { name: "express", ecosystem: "npm" }, version: "4.17.1" });

    const second = await liveCveLookup({ component: "express", version: "4.17.1", ecosystem: "node" }, { ...options, now: () => 1_000_000 + 60_000 });
    assert.equal(calls, 1, "cache hit must not refetch within TTL");
    assert.equal(second.cached, true);
    assert.equal(second.results.length, 2);
  });
});

test("expired cache refetches, and a failing fetch falls back to stale results with an error", async () => {
  await withDir(async (dir) => {
    let calls = 0;
    let fail = false;
    const fetchImpl: FetchLike = () => {
      calls++;
      if (fail) return Promise.reject(new Error("network down"));
      return jsonResponse({ vulns: [{ id: `OSV-${calls}`, summary: "Advisory" }] });
    };
    const base = { fetchImpl, cacheDir: dir, ttlMs: 1000, maxResults: 5 };
    const first = await liveCveLookup({ component: "express", version: "4.17.1", ecosystem: "npm" }, { ...base, now: () => 10_000 });
    assert.equal(first.results[0].cveId, "OSV-1");
    const expired = await liveCveLookup({ component: "express", version: "4.17.1", ecosystem: "npm" }, { ...base, now: () => 12_000 });
    assert.equal(calls, 2);
    assert.equal(expired.cached, false);
    assert.equal(expired.results[0].cveId, "OSV-2");

    fail = true;
    const stale = await liveCveLookup({ component: "express", version: "4.17.1", ecosystem: "npm" }, { ...base, now: () => 14_000 });
    assert.equal(stale.cached, true);
    assert.equal(stale.results[0].cveId, "OSV-2");
    assert.match(stale.error ?? "", /network down/);
  });
});

test("NVD lookup keeps only advisories whose description names the exact version", async () => {
  await withDir(async (dir) => {
    let requestedUrl = "";
    const fetchImpl: FetchLike = (url) => {
      requestedUrl = url;
      return jsonResponse({
        vulnerabilities: [
          {
            cve: {
              id: "CVE-2021-23017",
              descriptions: [{ lang: "en", value: "nginx 1.18.0 resolver off-by-one allows DNS spoofing." }],
              metrics: { cvssMetricV31: [{ cvssData: { baseScore: 7.7, baseSeverity: "HIGH" } }] },
            },
          },
          {
            cve: { id: "CVE-9999-0001", descriptions: [{ lang: "en", value: "Unrelated flaw in another nginx version 1.20.1." }] },
          },
        ],
      });
    };
    const outcome = await liveCveLookup({ component: "nginx", version: "1.18.0" }, {
      fetchImpl, cacheDir: dir, now: () => 50_000, ttlMs: CVE_CACHE_TTL_MS,
    });
    assert.equal(outcome.source, "NVD");
    assert.match(requestedUrl, /keywordSearch=nginx/);
    assert.equal(outcome.results.length, 1);
    assert.equal(outcome.results[0].cveId, "CVE-2021-23017");
    assert.equal(outcome.results[0].severity, "high");
    assert.equal(outcome.results[0].score, 7.7);
    assert.match(formatCveLeads(outcome, 50_000), /CVE lookup via NVD \(live\): 1 lead/);
    assert.match(formatCveLeads(outcome, 50_000), /Leads, not findings/);
  });
});

test("query_cve tool appends live leads only when component and version are supplied", async () => {
  await withDir(async (dir) => {
    let calls = 0;
    const fetchImpl: FetchLike = () => {
      calls++;
      return jsonResponse({ vulns: [{ id: "GHSA-live", summary: "Live advisory" }] });
    };
    const tool = createQueryCveTool({ cacheDir: dir, fetchImpl, now: () => 5000 });
    const text = async (args: Record<string, unknown>) => {
      const result = await tool.execute(args, dir);
      return typeof result === "string" ? result : result.output;
    };
    const noVersion = await text({ query: "zzz_no_match", component: "spring" });
    assert.match(noVersion, /No match in the limited offline catalog/);
    assert.equal(calls, 0);
    const catalogOnly = await text({ query: "spring actuator", component: "spring" });
    assert.match(catalogOnly, /Found 1 match\(es\) in the limited offline catalog/);
    assert.equal(calls, 0, "no exact version means no live lookup");

    const live = await text({ query: "express", component: "express", version: "4.17.1", ecosystem: "npm" });
    assert.equal(calls, 1);
    assert.match(live, /CVE lookup via OSV/);
    assert.match(live, /GHSA-live/);
    assert.match(live, /Live advisory/);

    const offlineOnly = await text({ query: "apache", component: "apache", version: "2.4.49" });
    assert.match(offlineOnly, /Offline version-matched lead\(s\) for apache 2\.4\.49/);
    assert.match(offlineOnly, /CVE-2021-41773/);
  });
});
