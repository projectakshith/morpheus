import test from "node:test";
import assert from "node:assert/strict";
import { RECON_PROVIDER_PROBES, createReconProviderCatalog } from "../src/security/reconProviders";

const EXPECTED = ["dnsx", "ffuf", "httpx", "katana", "naabu", "nmap", "nuclei", "subfinder", "uncover"];

test("recon provider inventory covers the core discovery lifecycle", () => {
  assert.deepEqual(RECON_PROVIDER_PROBES.map(item => item.providerId).sort(), EXPECTED);
  assert.equal(new Set(RECON_PROVIDER_PROBES.map(item => item.executable)).size, EXPECTED.length);
});

test("recon catalog exposes operation capabilities instead of scanner names", () => {
  const catalog = createReconProviderCatalog(Object.fromEntries(EXPECTED.map(id => [id, {
    state: "validated" as const,
    version: "1.0.0",
  }])));

  assert.equal(catalog.select({ capability: "subdomains.passive" }).provider.id, "subfinder");
  assert.equal(catalog.select({ capability: "dns.resolve", requiredFeatures: ["cname", "txt"] }).provider.id, "dnsx");
  assert.equal(catalog.select({ capability: "http.probe", requiredFeatures: ["jsonl", "tls"] }).provider.id, "httpx");
  assert.equal(catalog.select({ capability: "web.crawl", requiredFeatures: ["javascript"] }).provider.id, "katana");
  assert.equal(catalog.select({ capability: "network.ports" }).provider.id, "naabu");
  assert.equal(catalog.select({ capability: "network.services", requiredFeatures: ["service-detection"] }).provider.id, "nmap");
  assert.equal(catalog.select({ capability: "web.content-discovery" }).provider.id, "ffuf");
  assert.equal(catalog.select({ capability: "vulnerabilities.scan", requiredFeatures: ["templates"] }).provider.id, "nuclei");
  assert.equal(catalog.select({ capability: "internet.assets" }).provider.id, "uncover");
});

test("recon catalog preserves runtime readiness and rejects unavailable providers", () => {
  const catalog = createReconProviderCatalog({
    subfinder: { state: "unavailable", reason: "executable missing: subfinder" },
  });
  assert.throws(
    () => catalog.select({ capability: "subdomains.passive" }),
    /subfinder: provider unavailable: executable missing: subfinder/,
  );
});
