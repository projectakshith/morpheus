import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  grypeDriver,
  niktoDriver,
  checkovDriver,
  spectralDriver,
  APPSEC_DRIVERS,
  APPSEC_TOOL_REQUIREMENTS,
  parseGrypeReport,
  parseNiktoReport,
  parseCheckovReport,
  parseSpectralReport,
} from "../src/security/providers/appsecDrivers";
import { parseSemgrepOutput } from "../src/security/providers/sourceDrivers";

const FIXTURES = path.join(process.cwd(), "test", "fixtures", "appsec");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

const ROOT = "/tmp/engagement";
const OUT = "/out/invocation/derived";

/**
 * Every fixture here is verbatim output captured from the real binary on this
 * host:
 *   semgrep   1.186.0   --json --quiet --config RULESET PATHS
 *   grype     0.122.1   dir:PATH -o json -q
 *   nikto     2.6.1     -host URL -Format json -output FILE -nointeractive
 *   checkov   3.4.6     -d DIR -o json --quiet --compact
 *   spectral  6.17.1    lint SPEC -f json
 *
 * Each capture contains a shape that a guessed parser gets wrong: grype
 * capitalizes severity ("High"), nikto and checkov and spectral return a JSON
 * top-level ARRAY, spectral severity is an INTEGER and its lines are 0-based,
 * checkov leaves severity null, and semgrep returns the literal "requires
 * login" in fingerprint/lines rather than source.
 */

test("appsec drivers declare closed schemas and read-only local behaviour where applicable", () => {
  for (const driver of APPSEC_DRIVERS) {
    assert.equal(driver.schema.additionalProperties, false, `${driver.id} must reject unknown arguments`);
    assert.equal(APPSEC_TOOL_REQUIREMENTS[driver.id]?.tool, driver.executable);
  }
  // Local filesystem providers stay read-only and workspace-contained.
  for (const driver of [grypeDriver, checkovDriver, spectralDriver]) {
    assert.equal(driver.localArtifact, true, `${driver.id} must be a local provider`);
    assert.deepEqual(driver.effects, ["read"], `${driver.id} must be read-only`);
  }
  // Nikto talks to a live web server, so it is a network provider.
  assert.equal(niktoDriver.localArtifact, undefined);
  assert.ok(niktoDriver.effects.includes("external"));
});

test("local appsec drivers reject a path escape before any process runs", () => {
  for (const driver of [grypeDriver, checkovDriver]) {
    assert.throws(
      () => driver.build({ path: "../../etc" }, { workspaceRoot: ROOT, outputRoot: OUT }),
      /inside the engagement workspace/,
      `${driver.id} must reject a path escape`,
    );
  }
});

test("grype builds the captured command line and normalizes its capitalized severity", async () => {
  const invocation = grypeDriver.build({ path: "src" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.deepEqual(invocation.argv, ["dir:/tmp/engagement/src", "-o", "json", "-q"]);
  assert.deepEqual(invocation.targets, [`${ROOT}/src`]);

  const parsed = await grypeDriver.parse(read("grype-report.json"), undefined);
  assert.equal(parsed.malformed, 0);
  const vuln = parsed.observations.find(item => item.kind === "dependency_vulnerability");
  assert.ok(vuln);
  assert.equal(vuln!.confidence, "OBSERVED");
  assert.equal(vuln!.attributes.vulnerabilityId, "GHSA-35jh-r3h4-6jhm");
  assert.equal(vuln!.attributes.package, "lodash");
  assert.equal(vuln!.attributes.installedVersion, "4.17.20");
  assert.equal(vuln!.attributes.severity, "High", "grype capitalizes severity; it must be preserved verbatim");
  assert.equal(vuln!.attributes.fixedVersion, "4.17.21");
  assert.equal(vuln!.attributes.status, "fixed");
  assert.equal(vuln!.attributes.purl, "pkg:npm/lodash@4.17.20");

  const summary = parsed.observations.find(item => item.kind === "vulnerability_scan_summary");
  assert.equal(summary?.attributes.vulnerabilities, 1);
  assert.equal(summary?.attributes.scanner, "grype");
});

test("grype reports a match with no fix without inventing a fixed version", () => {
  const text = JSON.stringify({
    matches: [{
      vulnerability: { id: "GHSA-x", severity: "Low", fix: { versions: [], state: "wont-fix" } },
      artifact: { name: "pkg", version: "1.0.0", type: "npm", purl: "pkg:npm/pkg@1.0.0" },
    }],
  });
  const parsed = parseGrypeReport(text);
  const vuln = parsed.observations.find(item => item.kind === "dependency_vulnerability");
  assert.ok(vuln);
  assert.equal(vuln!.attributes.fixedVersion, undefined);
  assert.equal(vuln!.attributes.status, "wont-fix");
});

test("nikto builds the captured command line and parses its top-level array", async () => {
  const invocation = niktoDriver.build({ host: "https://example.edu", port: 8443 }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.deepEqual(invocation.argv, [
    "-host", "https://example.edu", "-port", "8443",
    "-Format", "json", "-output", `${OUT}/nikto.json`, "-nointeractive",
    "-maxtime", "300s",
  ]);
  assert.equal(invocation.writesFiles, true);
  assert.ok(invocation.targets.includes("https://example.edu"));

  const parsed = await niktoDriver.parse("", {
    outputDirectory: OUT,
    readFile: async () => read("nikto-report.json"),
    listFiles: async () => ["nikto.json"],
  });
  assert.equal(parsed.malformed, 0);
  const finding = parsed.observations.find(item => item.kind === "web_server_finding");
  assert.ok(finding, "nikto findings must normalize");
  assert.equal(finding!.confidence, "OBSERVED");
  assert.equal(finding!.attributes.id, "600720");
  assert.equal(finding!.attributes.method, "HEAD");
  assert.match(String(finding!.attributes.message), /outdated/);
  assert.equal(finding!.attributes.url, "/");
});

test("nikto keeps a null server banner as unknown instead of fabricating one", () => {
  const parsed = parseNiktoReport(read("nikto-report.json"));
  const host = parsed.observations.find(item => item.kind === "web_server_profile");
  assert.ok(host);
  assert.equal(host!.attributes.serverBanner, undefined);
  assert.equal(host!.attributes.port, 8099);
  assert.equal(parseNiktoReport("not json").malformed, 1);
});

test("checkov builds the captured command line and parses failed checks out of the array root", async () => {
  const invocation = checkovDriver.build({ path: "infra" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.deepEqual(invocation.argv, [
    "-d", `${ROOT}/infra`, "-o", "json", "--quiet", "--compact",
  ]);
  assert.equal(invocation.writesFiles, undefined, "checkov writes its report to stdout");

  const parsed = await checkovDriver.parse(read("checkov-report.json"), undefined);
  assert.equal(parsed.malformed, 0);
  const failed = parsed.observations.filter(item => item.kind === "iac_misconfiguration");
  assert.equal(failed.length, 2, "both captured failures must normalize");
  const sg = failed.find(item => item.attributes.checkId === "CKV_AWS_24");
  assert.ok(sg);
  assert.equal(sg!.attributes.checkName, "Ensure no security groups allow ingress from 0.0.0.0:0 to port 22");
  assert.equal(sg!.attributes.resource, "aws_security_group.sg");
  assert.equal(sg!.attributes.filePath, "/main.tf");
  assert.deepEqual(sg!.attributes.lineRange, [5, 12]);
  assert.equal(sg!.attributes.severity, undefined, "checkov left severity null; it must not be invented");
  assert.equal(sg!.attributes.checkType, "terraform");
});

test("checkov reports parsing errors instead of a clean bill", () => {
  const withErrors = JSON.stringify([{
    check_type: "terraform",
    results: { failed_checks: [] },
    summary: { passed: 1, failed: 0, skipped: 0, parsing_errors: 2, resource_count: 0, checkov_version: "3.4.6" },
  }]);
  const parsed = parseCheckovReport(withErrors);
  const summary = parsed.observations.find(item => item.kind === "iac_scan_summary");
  assert.equal(summary?.attributes.failed, 0);
  assert.equal(summary?.attributes.parsingErrors, 2);
  assert.ok(parsed.notes.some(note => /parsing/i.test(note)), "parsing errors must surface as a note");
  assert.equal(parseCheckovReport("[]").observations.length, 1);
  assert.equal(parseCheckovReport("{bad").malformed, 1);
});

test("spectral requires an operator-supplied ruleset and never passes a bare preset name", () => {
  assert.throws(
    () => spectralDriver.build({ spec: "openapi.yaml" }, { workspaceRoot: ROOT, outputRoot: OUT }),
    /ruleset/i,
    "a preset name such as spectral:oas is read as a file path and fails; a ruleset file is required",
  );
  const invocation = spectralDriver.build(
    { spec: "openapi.yaml", ruleset: ".spectral.yaml" },
    { workspaceRoot: ROOT, outputRoot: OUT },
  );
  assert.deepEqual(invocation.argv, [
    "lint", `${ROOT}/openapi.yaml`, "-f", "json", "--ruleset", `${ROOT}/.spectral.yaml`,
  ]);
});

test("spectral normalizes its integer severity and zero-based lines", async () => {
  const parsed = await spectralDriver.parse(read("spectral-report.json"), undefined);
  assert.equal(parsed.malformed, 0);
  const finding = parsed.observations.find(item => item.kind === "api_spec_finding");
  assert.ok(finding);
  assert.equal(finding!.attributes.code, "oas3-api-servers");
  assert.equal(finding!.attributes.severity, 1, "spectral severity is an integer 0/1/2");
  assert.equal(finding!.attributes.severityLabel, "warn", "1 maps to warn");
  assert.equal(finding!.attributes.startLine, 1, "spectral line 0 is reported as line 1");
  assert.deepEqual(finding!.attributes.path, []);
});

test("spectral maps its three integer severities to explicit labels", () => {
  const text = JSON.stringify([
    { code: "a", path: ["x"], message: "m", severity: 0, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, source: "s.yaml" },
    { code: "b", path: ["y"], message: "m", severity: 1, range: { start: { line: 4, character: 0 }, end: { line: 4, character: 1 } }, source: "s.yaml" },
    { code: "c", path: ["z"], message: "m", severity: 2, range: { start: { line: 9, character: 0 }, end: { line: 9, character: 1 } }, source: "s.yaml" },
  ]);
  const parsed = parseSpectralReport(text);
  const labels = parsed.observations
    .filter(item => item.kind === "api_spec_finding")
    .map(item => item.attributes.severityLabel);
  assert.deepEqual(labels, ["error", "warn", "info"]);
  const lines = parsed.observations
    .filter(item => item.kind === "api_spec_finding")
    .map(item => item.attributes.startLine);
  assert.deepEqual(lines, [1, 5, 10]);
});

test("the captured semgrep finding parses without mistaking gated fields for source", () => {
  const parsed = parseSemgrepOutput(read("semgrep-finding.json"));
  assert.equal(parsed.malformed, 0);
  const finding = parsed.observations.find(item => item.kind === "code_finding");
  assert.ok(finding);
  assert.equal(finding!.attributes.checkId, "test-eval");
  assert.equal(finding!.attributes.line, 1);
  assert.equal(finding!.attributes.severity, "ERROR");
  assert.equal(finding!.attributes.message, "eval of untrusted input");
  // semgrep 1.186.0 returned the literal "requires login" in these fields.
  assert.equal(finding!.attributes.confidence, undefined);
  const serialized = JSON.stringify(parsed.observations);
  assert.ok(!serialized.includes("requires login"), "a gated placeholder is not source content");
});

test("every appsec requirement fingerprints its real version banner", () => {
  // Banners captured verbatim from the installed binaries.
  assert.match("Application:         grype\nVersion:             0.122.1\n", APPSEC_TOOL_REQUIREMENTS.grype.versionPattern!);
  assert.match("Nikto 2.6.1 (LW 2.5)", APPSEC_TOOL_REQUIREMENTS.nikto.versionPattern!);
  assert.match("3.4.6", APPSEC_TOOL_REQUIREMENTS.checkov.versionPattern!);
  assert.match("6.17.1", APPSEC_TOOL_REQUIREMENTS.spectral.versionPattern!);

  for (const [tool, requirement] of Object.entries(APPSEC_TOOL_REQUIREMENTS)) {
    assert.doesNotMatch(`unrelated ${tool} wrapper v1.0.0`, requirement.versionPattern!, `${tool} fingerprint is too loose`);
  }
});
