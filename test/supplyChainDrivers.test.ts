import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  gitleaksDriver,
  syftDriver,
  trivyDriver,
  osvScannerDriver,
  SUPPLYCHAIN_DRIVERS,
  SUPPLYCHAIN_TOOL_REQUIREMENTS,
} from "../src/security/providers/supplyChainDrivers";
import type { ParseContext } from "../src/security/providers/types";

const FIXTURES = path.join(process.cwd(), "test", "fixtures", "supplychain");
const read = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

const ROOT = "/tmp/engagement";
const OUT = "/out/invocation/derived";

/**
 * Every fixture in test/fixtures/supplychain is verbatim output captured from
 * the real binary on a synthetic project, with absolute paths normalized so a
 * tool upgrade breaks a test rather than silently producing nothing.
 *
 * Captured with:
 *   gitleaks 8.30.1   detect --no-git --redact --exit-code 0 --report-format json
 *   syft 1.57.2       scan DIR -o syft-json=FILE -q
 *   trivy 0.76.2      fs --quiet --scanners vuln --format json --output FILE DIR
 *   osv-scanner 2.7.1 scan source --recursive --format json --output-file FILE DIR
 */

function reportContext(files: Record<string, string>): ParseContext {
  return {
    outputDirectory: OUT,
    readFile: async (absolutePath: string) => files[absolutePath] ?? files[path.basename(absolutePath)] ?? null,
    listFiles: async () => Object.keys(files).map(name => path.basename(name)),
  };
}

test("supply-chain drivers are closed, read-only, local, and workspace-contained", () => {
  for (const driver of SUPPLYCHAIN_DRIVERS) {
    assert.equal(driver.schema.additionalProperties, false, `${driver.id} must reject unknown arguments`);
    assert.equal(driver.localArtifact, true, `${driver.id} must be a local provider`);
    assert.deepEqual(driver.effects, ["read"], `${driver.id} must be read-only`);
    assert.deepEqual(driver.schema.required, ["path"], `${driver.id} must require a path`);
    assert.equal(SUPPLYCHAIN_TOOL_REQUIREMENTS[driver.id]?.tool, driver.executable);
    assert.throws(
      () => driver.build({ path: "../../etc" }, { workspaceRoot: ROOT, outputRoot: OUT }),
      /inside the engagement workspace/,
      `${driver.id} must reject a path escape`,
    );
    assert.throws(
      () => driver.build({ path: "/etc/passwd" }, { workspaceRoot: ROOT, outputRoot: OUT }),
      /inside the engagement workspace/,
      `${driver.id} must reject an absolute path`,
    );
  }
});

test("supply-chain drivers require an output directory before running", () => {
  for (const driver of SUPPLYCHAIN_DRIVERS) {
    assert.throws(
      () => driver.build({ path: "src" }, { workspaceRoot: ROOT }),
      /output directory/,
      `${driver.id} must demand an output directory`,
    );
  }
});

test("gitleaks builds the exact captured command line", () => {
  const invocation = gitleaksDriver.build({ path: "src" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.equal(invocation.writesFiles, true);
  assert.equal(invocation.outputDirectory, OUT);
  assert.deepEqual(invocation.argv, [
    "detect", "--no-git", "--redact", "--exit-code", "0",
    "--report-format", "json",
    "--report-path", `${OUT}/gitleaks.json`,
    "--source", `${ROOT}/src`,
    "--no-banner",
  ]);
  assert.deepEqual(invocation.targets, [`${ROOT}/src`]);
  assert.equal(invocation.requests, 1);
});

test("gitleaks normalizes a redacted finding without ever emitting the secret", async () => {
  const parsed = await gitleaksDriver.parse("", reportContext({ [`${OUT}/gitleaks.json`]: read("gitleaks-report.json") }));

  assert.equal(parsed.malformed, 0);
  const finding = parsed.observations.find(item => item.kind === "secret_finding");
  assert.ok(finding, "a secret finding must be normalized");
  assert.equal(finding!.confidence, "OBSERVED");
  assert.equal(finding!.target, "src/keys.ts");
  assert.equal(finding!.attributes.ruleId, "stripe-access-token");
  assert.equal(finding!.attributes.file, "src/keys.ts");
  assert.equal(finding!.attributes.startLine, 1);
  assert.equal(finding!.attributes.endLine, 1);
  assert.equal(finding!.attributes.entropy, 4.5);
  assert.equal(finding!.attributes.fingerprint, "src/keys.ts:stripe-access-token:1");
  assert.match(String(finding!.attributes.secretState), /^(redacted|withheld)$/);
  assert.equal(finding!.attributes.secret, undefined, "the raw secret must never enter an observation");

  const serialized = JSON.stringify(parsed.observations);
  assert.ok(!serialized.includes("REDACTED\""), "the redacted match text must not be re-emitted as loot");
});

test("a clean gitleaks scan is an explicit observation, not silence", async () => {
  const parsed = await gitleaksDriver.parse("", reportContext({ [`${OUT}/gitleaks.json`]: read("gitleaks-clean.json") }));
  assert.equal(parsed.malformed, 0);
  assert.equal(parsed.observations.length, 1);
  assert.equal(parsed.observations[0].kind, "secret_scan_summary");
  assert.equal(parsed.observations[0].attributes.findings, 0);
  assert.equal(parsed.observations[0].confidence, "DERIVED");
});

test("a missing or malformed gitleaks report is reported, never read as clean", async () => {
  const missing = await gitleaksDriver.parse("", reportContext({}));
  assert.equal(missing.observations.length, 0);
  assert.ok(missing.notes.some(note => /report/i.test(note)));

  const broken = await gitleaksDriver.parse("", reportContext({ [`${OUT}/gitleaks.json`]: "[{oops" }));
  assert.equal(broken.malformed, 1);
  assert.equal(broken.observations.length, 0);
});

test("syft builds the exact captured command line", () => {
  const invocation = syftDriver.build({ path: "src" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.equal(invocation.writesFiles, true);
  assert.deepEqual(invocation.argv, [
    "scan", `${ROOT}/src`, "-o", `syft-json=${OUT}/syft.json`, "-q",
  ]);
  assert.deepEqual(invocation.targets, [`${ROOT}/src`]);
});

test("syft normalizes packages and reports the SBOM denominator", async () => {
  const parsed = await syftDriver.parse("", reportContext({ [`${OUT}/syft.json`]: read("syft-sbom.json") }));
  assert.equal(parsed.malformed, 0);

  const packages = parsed.observations.filter(item => item.kind === "dependency_package");
  assert.equal(packages.length, 2, "both captured artifacts must normalize");
  const lodash = packages.find(item => item.attributes.name === "lodash");
  assert.ok(lodash);
  assert.equal(lodash!.attributes.version, "4.17.20");
  assert.equal(lodash!.attributes.purl, "pkg:npm/lodash@4.17.20");
  assert.equal(lodash!.attributes.ecosystem, "npm");
  assert.equal(lodash!.attributes.manifest, "/package-lock.json");

  const summary = parsed.observations.find(item => item.kind === "sbom_summary");
  assert.ok(summary);
  assert.equal(summary!.attributes.packages, 2);
  assert.equal(summary!.attributes.byEcosystem.npm, 2);
  assert.equal(summary!.confidence, "DERIVED");
});

test("a malformed SBOM yields no packages and no false clean bill", async () => {
  const broken = await syftDriver.parse("", reportContext({ [`${OUT}/syft.json`]: "{not json" }));
  assert.equal(broken.malformed, 1);
  assert.equal(broken.observations.filter(item => item.kind === "dependency_package").length, 0);
});

test("trivy builds the exact captured command line", () => {
  const invocation = trivyDriver.build({ path: "src" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.equal(invocation.writesFiles, true);
  assert.deepEqual(invocation.argv, [
    "fs", "--quiet", "--scanners", "vuln", "--format", "json",
    "--output", `${OUT}/trivy.json`, `${ROOT}/src`,
  ]);
});

test("trivy normalizes dependency vulnerabilities as observed scanner records", async () => {
  const parsed = await trivyDriver.parse("", reportContext({ [`${OUT}/trivy.json`]: read("trivy-fs.json") }));
  assert.equal(parsed.malformed, 0);

  const vuln = parsed.observations.find(item => item.kind === "dependency_vulnerability");
  assert.ok(vuln);
  assert.equal(vuln!.confidence, "OBSERVED");
  assert.equal(vuln!.target, "lodash@4.17.20");
  assert.equal(vuln!.attributes.vulnerabilityId, "CVE-2021-23337");
  assert.equal(vuln!.attributes.package, "lodash");
  assert.equal(vuln!.attributes.installedVersion, "4.17.20");
  assert.equal(vuln!.attributes.fixedVersion, "4.17.21");
  assert.equal(vuln!.attributes.severity, "HIGH");
  assert.equal(vuln!.attributes.status, "fixed");
  assert.deepEqual(vuln!.attributes.cweIds, ["CWE-94"]);
  assert.equal(vuln!.attributes.purl, "pkg:npm/lodash@4.17.20");

  const summary = parsed.observations.find(item => item.kind === "vulnerability_scan_summary");
  assert.ok(summary);
  assert.equal(summary!.attributes.vulnerabilities, 1);
  assert.equal(summary!.attributes.bySeverity.HIGH, 1);
});

test("an empty trivy result set is empty, not a clean bill of health", () => {
  const text = JSON.stringify({ SchemaVersion: 2, Results: [] });
  return trivyDriver.parse("", reportContext({ [`${OUT}/trivy.json`]: text })).then(parsed => {
    const summary = parsed.observations.find(item => item.kind === "vulnerability_scan_summary");
    assert.equal(summary?.attributes.vulnerabilities, 0);
    assert.equal(parsed.observations.filter(item => item.kind === "dependency_vulnerability").length, 0);
  });
});

test("osv-scanner builds the exact captured command line, avoiding the deprecated flag", () => {
  const invocation = osvScannerDriver.build({ path: "src" }, { workspaceRoot: ROOT, outputRoot: OUT });
  assert.equal(invocation.writesFiles, true);
  assert.deepEqual(invocation.argv, [
    "scan", "source", "--recursive", "--format", "json",
    "--output-file", `${OUT}/osv.json`, `${ROOT}/src`,
  ]);
  assert.ok(!invocation.argv.includes("--output"), "--output is deprecated in osv-scanner 2.7.1");
});

test("osv-scanner normalizes advisories with aliases and severity", async () => {
  const parsed = await osvScannerDriver.parse("", reportContext({ [`${OUT}/osv.json`]: read("osv-report.json") }));
  assert.equal(parsed.malformed, 0);

  const vuln = parsed.observations.find(item => item.kind === "dependency_vulnerability");
  assert.ok(vuln);
  assert.equal(vuln!.confidence, "OBSERVED");
  assert.equal(vuln!.target, "lodash@4.17.20");
  assert.equal(vuln!.attributes.advisoryId, "GHSA-29mw-wpgm-hmr9");
  assert.equal(vuln!.attributes.ecosystem, "npm");
  assert.ok(vuln!.attributes.aliases.includes("CVE-2020-28500"));
  assert.equal(vuln!.attributes.databaseSeverity, "MODERATE");
  assert.ok(vuln!.attributes.cweIds.includes("CWE-1333"));
  assert.equal(vuln!.attributes.cvssVector, "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L");
});

test("every supply-chain requirement fingerprints its own real version banner", () => {
  // Banners captured verbatim from the installed binaries.
  assert.match("8.30.1", SUPPLYCHAIN_TOOL_REQUIREMENTS.gitleaks.versionPattern!);
  assert.match("Application:   syft\nVersion:       1.57.2\n", SUPPLYCHAIN_TOOL_REQUIREMENTS.syft.versionPattern!);
  assert.match("Version: 0.76.2", SUPPLYCHAIN_TOOL_REQUIREMENTS.trivy.versionPattern!);
  assert.match("osv-scanner version: 2.7.1\nosv-scalibr version: 0.5.3\n", SUPPLYCHAIN_TOOL_REQUIREMENTS["osv-scanner"].versionPattern!);

  // A same-named unrelated program must not pass as the provider.
  for (const [tool, requirement] of Object.entries(SUPPLYCHAIN_TOOL_REQUIREMENTS)) {
    assert.doesNotMatch(`unrelated ${tool} wrapper v1.0.0`, requirement.versionPattern!, `${tool} fingerprint is too loose`);
  }
});
