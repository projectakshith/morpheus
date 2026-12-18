import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import {
  executeReconCapability,
  resetBudgetLedgers,
  type ReconExecutionDeps,
} from "../src/security/runtime/reconExecutor";
import { dnsxDriver, httpxDriver, nucleiDriver, subfinderDriver, ffufDriver } from "../src/security/providers/reconDrivers";
import type { BoundedProcessResult } from "../src/security/runtime/processRunner";

const NOW = new Date();
const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1", maxTotalRequests: 5000, allowedHosts: ["example.edu", "*.example.edu"] }, NOW);

function processResult(overrides: Partial<BoundedProcessResult> = {}): BoundedProcessResult {
  const artifact = (name: string) => ({ path: `/tmp/${name}`, sha256: "a".repeat(64), sizeBytes: 10, totalBytes: 10, truncated: false });
  return {
    id: "run-1",
    status: "completed",
    exitCode: 0,
    signal: null,
    startedAt: NOW.toISOString(),
    completedAt: NOW.toISOString(),
    durationMs: 5,
    stdout: artifact("out"),
    stderr: artifact("err"),
    ...overrides,
  };
}

async function harness(options: {
  stdout?: string;
  stderr?: string;
  result?: Partial<BoundedProcessResult>;
  ready?: boolean;
  reason?: string;
  ledger?: BudgetLedger;
  run?: ReconExecutionDeps["runProcess"];
}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-exec-"));
  const stdoutPath = path.join(root, "stdout.jsonl");
  const stderrPath = path.join(root, "stderr.log");
  const stdoutText = options.stdout ?? "";
  const stderrText = options.stderr ?? "";
  await fs.writeFile(stdoutPath, stdoutText, "utf8");
  await fs.writeFile(stderrPath, stderrText, "utf8");
  const artifactFor = (file: string, text: string) => ({
    path: file,
    sha256: createHash("sha256").update(text).digest("hex"),
    sizeBytes: Buffer.byteLength(text),
    totalBytes: Buffer.byteLength(text),
    truncated: false,
  });
  const ledger = options.ledger ?? new BudgetLedger({ requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000 });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: (requirement) => (options.ready === false
      ? {
          tool: requirement.tool,
          executablePath: null,
          executable: requirement.executables[0],
          env: {},
          missingEnv: [],
          source: "not-found" as const,
          notes: [options.reason ?? "executable missing"],
        }
      : {
          tool: requirement.tool,
          executablePath: `/usr/local/bin/${requirement.executables[0]}`,
          executable: requirement.executables[0],
          env: {},
          missingEnv: [],
          source: "path" as const,
          notes: [],
        }),
    verifyProviderTool: async (_resolved, requirement) => (options.ready === false
      ? { state: "unavailable", reason: options.reason ?? `not installed: ${requirement.executables[0]}` }
      : { state: "validated", version: "1.2.3" }),
    planProviderInstall: (requirement) => ({
      tool: requirement.tool,
      packageManager: "brew" as const,
      argv: ["brew", "install", requirement.tool],
      description: `Install ${requirement.tool}.`,
      estimatedBytes: null,
      requiresElevation: false,
      verify: { executable: requirement.executables[0], versionArgs: [...requirement.versionArgs] },
    }),
    runProcess: options.run ?? (async () => processResult({
      stdout: artifactFor(stdoutPath, stdoutText),
      stderr: artifactFor(stderrPath, stderrText),
      ...options.result,
    })),
    resolveHost: async () => ["8.8.8.8"],
    ledgerFor: () => ledger,
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.evidence.json`),
  };
  return { root, deps, ledger };
}

test("schema violations block execution before any process runs", async () => {
  let ran = false;
  const { deps } = await harness({ run: async () => { ran = true; return processResult(); } });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-1",
    arguments: { names: ["example.edu"], recordTypes: ["a", "BOGUS"] },
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(ran, false);
  const enumFailure = result.diagnostics.find(item => item.code === "INVALID_ENUM");
  assert.ok(enumFailure);
  assert.equal(enumFailure.path, "/recordTypes/1");
});

test("unknown arguments are rejected rather than silently ignored", async () => {
  const { deps } = await harness({});
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-2",
    arguments: { names: ["example.edu"], resolver: "8.8.8.8" },
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "UNKNOWN_FIELD");
});

test("out-of-scope targets block and are recorded as skipped coverage", async () => {
  const { deps } = await harness({});
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-3",
    arguments: { names: ["evil.example"] },
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "OUT_OF_SCOPE");
  assert.deepEqual(result.coverage.skipped, ["evil.example"]);
});

test("unavailable providers block with an actionable prerequisite", async () => {
  const { deps } = await harness({ ready: false, reason: "executable missing: dnsx" });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-4",
    arguments: { names: ["example.edu"] },
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "PROVIDER_UNAVAILABLE");
  // The bridge returns an executable install plan, not a generic hint.
  assert.ok(result.installPlan, "an absent provider must carry an install plan");
  assert.equal(result.installPlan!.tool, "dnsx");
  assert.ok(
    /install dnsx/.test(result.diagnostics[0].correction ?? ""),
    `correction should name the install: ${result.diagnostics[0].correction}`,
  );
  assert.ok(result.installPlan!.verify, "the plan must describe how it will be verified");
});

test("successful dnsx execution normalizes records and commits budget", async () => {
  const stdout = [
    JSON.stringify({ host: "example.edu", a: ["93.184.216.34"], status_code: "NOERROR" }),
    JSON.stringify({ host: "api.example.edu", cname: ["example.edu"], status_code: "NOERROR" }),
    JSON.stringify({ host: "dead.example.edu", status_code: "NXDOMAIN" }),
  ].join("\n");
  const { deps, ledger } = await harness({ stdout });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-5",
    arguments: { names: ["example.edu", "api.example.edu", "dead.example.edu"], recordTypes: ["a", "cname"] },
  }, deps);

  assert.equal(result.status, "success");
  assert.equal(result.provider.id, "dnsx");
  assert.equal(result.provider.version, "1.2.3");
  assert.ok(result.observations.some(item => item.kind === "dns_a" && item.target === "example.edu"));
  assert.ok(result.observations.some(item => item.kind === "dns_cname" && item.target === "api.example.edu"));
  assert.ok(result.observations.some(item => item.kind === "dns_status" && item.attributes.status === "NXDOMAIN"));
  assert.deepEqual(result.coverage.completed.sort(), ["api.example.edu", "example.edu"]);
  assert.deepEqual(result.coverage.unresolved, ["dead.example.edu"]);
  assert.equal(result.artifacts.length, 2);
  assert.equal(ledger.snapshot().consumed.requests, result.budget.actual.requests);
  assert.ok(result.suggestedNextActions.some(action => action.capability === "http.probe"));
});

test("malformed and truncated output still yields salvaged observations", async () => {
  const stdout = [
    JSON.stringify({ host: "example.edu", a: ["93.184.216.34"] }),
    "{not json at all",
    JSON.stringify({ host: "api.example.edu", a: ["93.184.216.35"] }),
    '{"host":"trunc.example.edu","a":["93',
  ].join("\n");
  const { deps } = await harness({ stdout, result: { status: "timed_out", exitCode: null } });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-6",
    arguments: { names: ["example.edu", "api.example.edu", "trunc.example.edu"] },
  }, deps);

  assert.equal(result.status, "timed_out");
  assert.equal(result.counts.malformed, 2);
  assert.equal(result.observations.filter(item => item.kind === "dns_a").length, 2);
  assert.ok(result.coverage.blindSpots.some(entry => /unparseable/.test(entry)));
  assert.equal(result.diagnostics[0].code, "TIMEOUT");
});

test("empty output reports empty rather than success", async () => {
  const { deps } = await harness({ stdout: "" });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-7",
    arguments: { names: ["example.edu"] },
  }, deps);
  assert.equal(result.status, "empty");
  assert.deepEqual(result.coverage.unresolved, ["example.edu"]);
});

test("nonzero exit without observations is a failure with stderr retained", async () => {
  const { deps } = await harness({ stdout: "noise\n", result: { status: "failed", exitCode: 2 } });
  const result = await executeReconCapability({
    capability: "http.probe",
    invocationId: "inv-8",
    arguments: { targets: ["example.edu"] },
  }, deps);
  assert.equal(result.status, "failed");
  assert.equal(result.diagnostics[0].code, "NONZERO_EXIT");
  assert.ok(result.artifacts.some(item => item.kind === "provider-stderr"));
});

test("an exhausted budget blocks the next execution without spawning", async () => {
  const ledger = new BudgetLedger({ requests: 1, durationMs: 1000, dataBytes: 10, concurrency: 1, targets: 1 });
  let ran = false;
  const { deps } = await harness({ ledger, run: async () => { ran = true; return processResult(); } });
  const result = await executeReconCapability({
    capability: "dns.resolve",
    invocationId: "inv-9",
    arguments: { names: ["example.edu", "api.example.edu"] },
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "BUDGET_EXCEEDED");
  assert.equal(ran, false);
});

test("sequential provider runs never exhaust concurrency capacity", async () => {
  const ledger = new BudgetLedger({ requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 4, targets: 1000 });
  const { deps } = await harness({ ledger, stdout: "" });
  for (let index = 0; index < 3; index++) {
    const result = await executeReconCapability({
      capability: "dns.resolve",
      invocationId: `inv-seq-${index}`,
      arguments: { names: ["example.edu"] },
    }, deps);
    assert.equal(
      result.diagnostics.some(item => item.code === "BUDGET_EXCEEDED"),
      false,
      `run ${index} must not hit the concurrency budget`
    );
    assert.notEqual(result.status, "blocked");
  }
  assert.equal(ledger.snapshot().available.concurrency, 4);
  assert.equal(ledger.snapshot().consumed.concurrency, 0);
});

test("drivers build shell-free argv and never accept raw flags", () => {
  const dns = dnsxDriver.build({ names: ["example.edu"], recordTypes: ["a", "txt"] }, {});
  assert.deepEqual(dns.argv.slice(0, 4), ["-json", "-silent", "-resp", "-timeout"]);
  assert.ok(dns.argv.includes("-a") && dns.argv.includes("-txt"));
  assert.equal(dns.stdin, "example.edu\n");

  assert.deepEqual(Object.keys(dnsxDriver.schema.properties!).sort(), ["concurrency", "names", "recordTypes", "timeoutMs"]);
  for (const driver of [dnsxDriver, httpxDriver, subfinderDriver, nucleiDriver]) {
    assert.equal(driver.schema.additionalProperties, false);
    assert.equal(driver.schema.type, "object");
  }
  assert.equal(ffufDriver.schema.additionalProperties, false);
  assert.throws(() => ffufDriver.build({ baseUrl: "https://example.edu", wordlist: "../../etc/passwd" }, {}), /bare filename/);
  assert.throws(() => ffufDriver.build({ baseUrl: "https://example.edu", wordlist: "common.txt" }, {}), /wordlist directory/);
  const ffuf = ffufDriver.build({ baseUrl: "https://example.edu", wordlist: "common.txt" }, { wordlistRoot: "/opt/lists" });
  assert.ok(ffuf.argv.includes("/opt/lists/common.txt"));
  assert.equal(ffuf.argv.some(arg => /[\n\r]/.test(arg)), false);
});

test("nuclei matches stay leads requiring verification", () => {
  const parsed = nucleiDriver.parse(JSON.stringify({
    "template-id": "CVE-2024-0001",
    info: { name: "Example RCE", severity: "critical", reference: ["https://example.test/a"] },
    "matched-at": "https://example.edu/x",
    type: "http",
  }));
  assert.equal(parsed.observations[0].kind, "vulnerability_lead");
  assert.equal(parsed.observations[0].confidence, "DERIVED");
  assert.equal(parsed.observations[0].attributes.severity, "critical");
});

test("budget ledgers are isolated per engagement fixture", async () => {
  resetBudgetLedgers();
  const { deps } = await harness({ stdout: JSON.stringify({ host: "example.edu", a: ["1.2.3.4"] }) });
  const first = await executeReconCapability({ capability: "dns.resolve", invocationId: "inv-10", arguments: { names: ["example.edu"] } }, deps);
  assert.equal(first.status, "success");
});
