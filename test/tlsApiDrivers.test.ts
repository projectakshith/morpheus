import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  sslyzeDriver,
  schemathesisDriver,
  TLSAPI_DRIVERS,
  TLSAPI_TOOL_REQUIREMENTS,
  parseSslyzeReport,
  parseSchemathesisJunit,
} from "../src/security/providers/tlsApiDrivers";

const FIXTURES = path.join(process.cwd(), "test", "fixtures", "tlsapi");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

const ROOT = "/tmp/engagement";
const OUT = "/out/invocation/derived";

/**
 * Captured from the real binaries on this host:
 *   sslyze       6.2.0   --json_out=FILE --quiet HOST:PORT   (against a LOCAL TLS server)
 *   schemathesis 4.4.4   run --url BASE --report junit --report-dir DIR SCHEMA  (against a LOCAL API)
 *
 * The shapes that a guessed parser gets wrong:
 *  - every sslyze sub-scanner is wrapped in {status, result, error_reason,
 *    error_trace}, so cipher data lives at
 *    tls_1_2_cipher_suites.result.accepted_cipher_suites, not one level up;
 *  - `sslyze --version` prints USAGE, so the version banner only appears in
 *    --help output and in the JSON's sslyze_version field;
 *  - schemathesis emits junit/vcr/har only — there is no JSON report — and its
 *    failure text carries a literal `curl` reproduction command.
 */

test("tls/api drivers are closed and typed", () => {
  for (const driver of TLSAPI_DRIVERS) {
    assert.equal(driver.schema.additionalProperties, false, `${driver.id} must reject unknown arguments`);
    assert.equal(TLSAPI_TOOL_REQUIREMENTS[driver.id]?.tool, driver.executable);
  }
  // sslyze talks to a live endpoint.
  assert.ok(sslyzeDriver.effects.includes("external"));
  assert.equal(sslyzeDriver.localArtifact, undefined);
  // schemathesis reads a local schema but issues live requests.
  assert.ok(schemathesisDriver.effects.includes("external"));
});

test("sslyze builds the captured command line", () => {
  const invocation = sslyzeDriver.build({ target: "example.edu" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.deepEqual(invocation.argv, [
    "--json_out", `${OUT}/sslyze.json`, "--quiet", "example.edu:443",
  ]);
  assert.equal(invocation.writesFiles, true);
  assert.deepEqual(invocation.targets, ["example.edu:443"]);

  const withPort = sslyzeDriver.build({ target: "example.edu", port: 8443 }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.equal(withPort.argv[withPort.argv.length - 1], "example.edu:8443");

  assert.throws(() => sslyzeDriver.build({ target: "" }, { workspaceRoot: ROOT, outputRoot: OUT }), /target/);
});

test("sslyze reads cipher and certificate data through its per-scanner envelope", async () => {
  const parsed = await sslyzeDriver.parse("", {
    outputDirectory: OUT,
    readFile: async () => read("sslyze-report.json"),
    listFiles: async () => ["sslyze.json"],
  });

  assert.equal(parsed.malformed, 0);

  // The envelope is the trap: result lives one level deeper than it looks.
  const ciphers = parsed.observations.find(item => item.kind === "tls_cipher_suites");
  assert.ok(ciphers, "cipher suites must normalize through .result");
  assert.equal(ciphers!.attributes.tls12Supported, true);
  assert.ok((ciphers!.attributes.tls12Accepted as string[]).length > 0);
  assert.ok((ciphers!.attributes.tls12Accepted as string[]).includes("TLS_RSA_WITH_CAMELLIA_256_CBC_SHA256"));

  const cert = parsed.observations.find(item => item.kind === "tls_certificate");
  assert.ok(cert, "certificate info must normalize through .result");
  assert.equal(cert!.attributes.trustStoresEvaluated, 5);
  assert.equal(cert!.attributes.trustStoresPassed, 0, "the local self-signed chain fails every trust store");
  assert.ok((cert!.attributes.failedTrustStores as string[]).includes("Mozilla"));

  const vuln = parsed.observations.find(item => item.kind === "tls_vulnerability");
  assert.ok(vuln);
  assert.equal(vuln!.attributes.heartbleed, false);
  assert.equal(vuln!.attributes.opensslCcsInjection, false);
});

test("sslyze records the scan target and never invents a banner", async () => {
  const parsed = await sslyzeDriver.parse("", {
    outputDirectory: OUT,
    readFile: async () => read("sslyze-report.json"),
    listFiles: async () => ["sslyze.json"],
  });
  const target = parsed.observations.find(item => item.kind === "tls_endpoint");
  assert.ok(target);
  assert.equal(target!.attributes.hostname, "127.0.0.1");
  assert.equal(target!.attributes.port, 8443);
  assert.equal(target!.attributes.scanStatus, "COMPLETED");
  assert.equal(target!.attributes.sslyzeVersion, "6.2.0");
});

test("sslyze survives a scanner envelope that failed instead of crashing", () => {
  const text = JSON.stringify({
    sslyze_version: "6.2.0",
    server_scan_results: [{
      server_location: { hostname: "10.0.0.1", port: 443 },
      scan_status: "COMPLETED",
      connectivity_status: "COMPLETED",
      scan_result: {
        tls_1_2_cipher_suites: { status: "ERROR", error_reason: "timeout", result: null },
        certificate_info: { status: "COMPLETED", result: { certificate_deployments: [] } },
      },
    }],
  });
  const parsed = parseSslyzeReport(text);
  assert.equal(parsed.malformed, 0);
  assert.ok(parsed.notes.some(note => /tls_1_2_cipher_suites/.test(note)), "a failed scanner must be reported, not silently skipped");
  assert.equal(parsed.observations.filter(item => item.kind === "tls_cipher_suites").length, 0);
  assert.equal(parseSslyzeReport("nope").malformed, 1);
});

test("schemathesis requires a schema and a base URL, and reports junit only", () => {
  assert.throws(
    () => schemathesisDriver.build({ schema: "openapi.json" }, { workspaceRoot: ROOT, outputRoot: OUT }),
    /baseUrl/,
  );
  const invocation = schemathesisDriver.build(
    { schema: "openapi.json", baseUrl: "https://example.edu" },
    { workspaceRoot: ROOT, outputRoot: OUT },
  );
  assert.deepEqual(invocation.argv, [
    "run", "--url", "https://example.edu",
    "--report", "junit", "--report-dir", OUT,
    `${ROOT}/openapi.json`,
  ]);
  assert.equal(invocation.writesFiles, true);
  assert.ok(!invocation.argv.some(arg => arg.endsWith(".json") && arg.includes("report")), "schemathesis has no JSON report format");
});

test("schemathesis parses failures out of junit and captures the curl reproduction", async () => {
  const parsed = await schemathesisDriver.parse("", {
    outputDirectory: OUT,
    readFile: async () => read("schemathesis-junit.xml"),
    listFiles: async () => ["junit-20261124T161947Z.xml"],
  });

  assert.equal(parsed.malformed, 0);
  const failure = parsed.observations.find(item => item.kind === "api_test_failure");
  assert.ok(failure, "a junit <failure> must normalize");
  assert.equal(failure!.confidence, "OBSERVED");
  assert.equal(failure!.attributes.operation, "GET /users/<int:uid>");
  assert.equal(failure!.attributes.unsupportedMethod, "TRACE");
  assert.ok(String(failure!.attributes.reproduce).startsWith("curl -X TRACE"), "the reproduction command must be preserved");

  const skipped = parsed.observations.find(item => item.kind === "api_operation_skipped");
  assert.ok(skipped, "a junit <skipped> is not a pass and must be visible");
  assert.equal(skipped!.attributes.operation, "GET /users");
  assert.match(String(skipped!.attributes.reason), /No examples/);

  const summary = parsed.observations.find(item => item.kind === "api_test_summary");
  assert.ok(summary);
  assert.equal(summary!.attributes.failures, 1);
  assert.equal(summary!.attributes.tests, 2);
  assert.equal(summary!.attributes.skipped, 2);
});

test("a junit report with no failures is summarized, not treated as proof", () => {
  const clean = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<testsuites failures="0" tests="1" errors="0">',
    '<testsuite name="schemathesis" failures="0" tests="1" skipped="0" errors="0">',
    '<testcase name="GET /health" time="0.01"/>',
    "</testsuite></testsuites>",
  ].join("\n");
  const parsed = parseSchemathesisJunit(clean);
  const summary = parsed.observations.find(item => item.kind === "api_test_summary");
  assert.ok(summary);
  assert.equal(summary!.attributes.failures, 0);
  assert.equal(parsed.observations.filter(item => item.kind === "api_test_failure").length, 0);
  assert.equal(parseSchemathesisJunit("").malformed, 0);
});

test("an absent schemathesis report is inconclusive, never clean", () => {
  return schemathesisDriver.parse("", {
    outputDirectory: OUT,
    readFile: async () => null,
    listFiles: async () => [],
  }).then(parsed => {
    assert.equal(parsed.observations.length, 0);
    assert.ok(parsed.notes.some(note => /report|inconclusive/i.test(note)));
  });
});

test("tls/api requirements fingerprint their real banners", () => {
  // sslyze prints USAGE for --version; the banner only appears in --help.
  assert.match("SSLyze version 6.2.0", TLSAPI_TOOL_REQUIREMENTS.sslyze.versionPattern!);
  assert.deepEqual(TLSAPI_TOOL_REQUIREMENTS.sslyze.versionArgs, ["--help"]);
  assert.match("schemathesis, version 4.4.4", TLSAPI_TOOL_REQUIREMENTS.schemathesis.versionPattern!);

  for (const [tool, requirement] of Object.entries(TLSAPI_TOOL_REQUIREMENTS)) {
    assert.doesNotMatch(`unrelated ${tool} wrapper v1.0.0`, requirement.versionPattern!, `${tool} fingerprint is too loose`);
  }
});
