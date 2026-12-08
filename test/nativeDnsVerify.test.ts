import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import {
  executeReconCapability,
  resetBudgetLedgers,
  type ReconExecutionDeps,
} from "../src/security/runtime/reconExecutor";
import { resolveDriver } from "../src/security/providers/registry";
import {
  dnsVerifyDriver,
  verifyDnsNames,
  WILDCARD_PROBE_LABEL,
  type DnsResolver,
} from "../src/security/providers/nativeDnsVerify";

const NOW = new Date();

/**
 * Native DNS verification.
 *
 * A passive source reporting a hostname is not proof the name resolves, and a
 * name that resolves is not proof it was ever individually created — a wildcard
 * record makes any label under it resolve.
 *
 * The resolver is injected so every verdict here is derived deterministically
 * rather than from live DNS.
 */

/** Builds a resolver from a table; a missing entry behaves like NXDOMAIN. */
function tableResolver(table: Record<string, string[] | "nxdomain" | "servfail">): DnsResolver {
  return async (host: string) => {
    const entry = table[host];
    if (entry === undefined || entry === "nxdomain") {
      const error = new Error(`getaddrinfo ENOTFOUND ${host}`) as NodeJS.ErrnoException;
      error.code = "ENOTFOUND";
      throw error;
    }
    if (entry === "servfail") {
      const error = new Error(`getaddrinfo ESERVFAIL ${host}`) as NodeJS.ErrnoException;
      error.code = "ESERVFAIL";
      throw error;
    }
    return entry;
  };
}

test("dns verification is a native capability with no binary", () => {
  const entry = resolveDriver("dns.verify");
  assert.ok(entry, "dns.verify must be registered");
  assert.equal(entry!.driver.id, "native-dns-verify");
  assert.equal(entry!.family, "native");
  assert.deepEqual(entry!.requirement.executables, []);
  assert.equal(dnsVerifyDriver.native !== undefined, true);
  assert.equal(dnsVerifyDriver.schema.additionalProperties, false);
});

test("a wildcard parent makes an individual resolution untrustworthy", async () => {
  // *.example.edu resolves, so app.example.edu resolving proves nothing.
  const resolve = tableResolver({
    [`${WILDCARD_PROBE_LABEL}.example.edu`]: ["203.0.113.10"],
    "app.example.edu": ["203.0.113.10"],
  });

  const result = await verifyDnsNames(["app.example.edu"], resolve);
  const finding = result.findings[0];
  assert.equal(finding.name, "app.example.edu");
  assert.equal(finding.verdict, "wildcard-derived");
  assert.equal(finding.resolves, true);
  assert.equal(finding.wildcardSuspected, true);
  assert.deepEqual(finding.wildcardAddresses, ["203.0.113.10"]);
  assert.equal(finding.addressMatchesWildcard, true);
});

test("a name that resolves to something other than the wildcard is a real record", async () => {
  const resolve = tableResolver({
    [`${WILDCARD_PROBE_LABEL}.example.edu`]: ["203.0.113.10"],
    "api.example.edu": ["198.51.100.7"],
  });

  const result = await verifyDnsNames(["api.example.edu"], resolve);
  const finding = result.findings[0];
  assert.equal(finding.verdict, "resolves");
  assert.equal(finding.addressMatchesWildcard, false);
  assert.deepEqual(finding.addresses, ["198.51.100.7"]);
});

test("a name with no wildcard parent that resolves is confirmed to resolve", async () => {
  const resolve = tableResolver({ "api.example.edu": ["198.51.100.7"] });
  const result = await verifyDnsNames(["api.example.edu"], resolve);
  const finding = result.findings[0];
  assert.equal(finding.verdict, "resolves");
  assert.equal(finding.wildcardSuspected, false);
});

test("NXDOMAIN is does-not-resolve, never a silent success", async () => {
  const resolve = tableResolver({});
  const result = await verifyDnsNames(["gone.example.edu"], resolve);
  const finding = result.findings[0];
  assert.equal(finding.verdict, "does-not-resolve");
  assert.equal(finding.resolves, false);
  assert.deepEqual(finding.addresses, []);
});

test("a resolver failure is unresolved, not does-not-resolve", async () => {
  // SERVFAIL says nothing about whether the name exists.
  const resolve = tableResolver({ "flaky.example.edu": "servfail" });
  const result = await verifyDnsNames(["flaky.example.edu"], resolve);
  const finding = result.findings[0];
  assert.equal(finding.verdict, "unresolved");
  assert.match(String(finding.reason), /ESERVFAIL|servfail/i);
});

test("a changed record is reported as stale against a prior observation", async () => {
  const resolve = tableResolver({ "api.example.edu": ["198.51.100.99"] });
  const result = await verifyDnsNames(
    ["api.example.edu"],
    resolve,
    { "api.example.edu": ["198.51.100.7"] },
  );
  const finding = result.findings[0];
  assert.equal(finding.verdict, "changed");
  assert.deepEqual(finding.previousAddresses, ["198.51.100.7"]);
  assert.deepEqual(finding.addresses, ["198.51.100.99"]);
});

test("an unchanged record is not reported as stale", async () => {
  const resolve = tableResolver({ "api.example.edu": ["198.51.100.7"] });
  const result = await verifyDnsNames(
    ["api.example.edu"],
    resolve,
    { "api.example.edu": ["198.51.100.7"] },
  );
  assert.equal(result.findings[0].verdict, "resolves");
});

test("the wildcard probe runs once per parent, not once per name", async () => {
  const seen: string[] = [];
  const resolve: DnsResolver = async (host: string) => {
    seen.push(host);
    if (host.startsWith(WILDCARD_PROBE_LABEL)) {
      const error = new Error("ENOTFOUND") as NodeJS.ErrnoException;
      error.code = "ENOTFOUND";
      throw error;
    }
    return ["198.51.100.7"];
  };

  await verifyDnsNames(
    ["a.example.edu", "b.example.edu", "c.example.edu"],
    resolve,
  );
  const probes = seen.filter(host => host.startsWith(WILDCARD_PROBE_LABEL));
  assert.equal(probes.length, 1, "one wildcard probe per parent domain");
});

test("DNS request accounting counts one wildcard probe per distinct parent", () => {
  const invocation = dnsVerifyDriver.build({ names: ["a.example.edu", "b.example.edu", "c.other.edu"] }, { workspaceRoot: "/tmp" });
  assert.equal(invocation.requests, 5, "three name lookups plus two distinct parent probes");
  assert.equal(dnsVerifyDriver.requestCeiling({ names: ["a.example.edu", "b.example.edu", "c.other.edu"] }), 5);
});

test("the driver requires names and keeps its schema closed", () => {
  assert.throws(
    () => dnsVerifyDriver.build({}, { workspaceRoot: "/tmp" }),
    /names/i,
  );
  assert.throws(
    () => dnsVerifyDriver.build({ names: [] }, { workspaceRoot: "/tmp" }),
    /names/i,
  );
  // Unknown arguments are rejected by the closed schema before build() runs.
  assert.equal(dnsVerifyDriver.schema.additionalProperties, false);

  const invocation = dnsVerifyDriver.build({ names: ["a.example.edu"] }, { workspaceRoot: "/tmp" });
  assert.deepEqual(invocation.targets, ["a.example.edu"]);
  assert.ok(invocation.requests >= 2, "one lookup plus one wildcard probe");
});

test("NXDOMAIN reaches dns.verify instead of being rejected by the executor preflight", async () => {
  resetBudgetLedgers();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-dnsverify-nxdomain-"));
  const engagement = createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["example.edu", "*.example.edu"],
    // Keep the public-resolution guard active: NXDOMAIN is the result under test.
    allowPrivateTargets: false,
  }, NOW);
  const ledger = new BudgetLedger({
    requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
  });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: () => { throw new Error("native provider must not resolve a binary"); },
    verifyProviderTool: async () => { throw new Error("native provider must not verify a binary"); },
    resolveHost: tableResolver({}),
    ledgerFor: () => ledger,
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
  };

  const result = await executeReconCapability({
    capability: "dns.verify",
    invocationId: "dns-verify-nxdomain",
    arguments: { names: ["gone.example.edu"] },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
  assert.equal(result.observations.find(item => item.kind === "dns_verification")?.attributes.verdict, "does-not-resolve");
});

test("the executor passes its resolver through the native seam", async () => {
  resetBudgetLedgers();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-dnsverify-"));
  const engagement = createEngagement({
    target: "example.edu",
    authorizedBy: "ENG-1",
    maxTotalRequests: 5000,
    allowedHosts: ["example.edu", "*.example.edu"],
    // Documentation ranges (and any non-public address) are refused unless the
    // engagement opts in; this test is about resolver passthrough, not routing.
    allowPrivateTargets: true,
  }, NOW);
  const ledger = new BudgetLedger({
    requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
  });
  const resolve = tableResolver({
    [`${WILDCARD_PROBE_LABEL}.example.edu`]: ["203.0.113.10"],
    "app.example.edu": ["203.0.113.10"],
  });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: () => { throw new Error("native provider must not resolve a binary"); },
    verifyProviderTool: async () => { throw new Error("native provider must not verify a binary"); },
    resolveHost: resolve,
    ledgerFor: () => ledger,
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
  };

  const result = await executeReconCapability({
    capability: "dns.verify",
    invocationId: "dns-verify-1",
    arguments: { names: ["app.example.edu"] },
    cwd: process.cwd(),
  }, deps);

  assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
  const finding = result.observations.find(item => item.kind === "dns_verification");
  assert.ok(finding, "a dns verification observation must be produced");
  assert.equal(finding!.attributes.verdict, "wildcard-derived");
  assert.equal(finding!.attributes.wildcardSuspected, true);
});
