import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSemgrepOutput,
  semgrepDriver,
  SOURCE_TOOL_REQUIREMENTS,
} from "../src/security/providers/sourceDrivers";

test("Semgrep builds closed, workspace-contained argv", () => {
  const invocation = semgrepDriver.build({
    paths: ["src", "test"],
    ruleSet: "p/owasp-top-ten",
  }, { workspaceRoot: "/tmp/engagement" });

  assert.deepEqual(invocation.argv, [
    "--json", "--quiet", "--config", "p/owasp-top-ten", "/tmp/engagement/src", "/tmp/engagement/test", "--timeout", "300",
  ]);
  assert.deepEqual(invocation.targets, ["/tmp/engagement/src", "/tmp/engagement/test"]);
  assert.equal(invocation.requests, 1);
  assert.throws(
    () => semgrepDriver.build({ paths: ["../outside"], ruleSet: "auto" }, { workspaceRoot: "/tmp/engagement" }),
    /inside the engagement workspace/,
  );
});

test("Semgrep normalizes findings and salvages malformed JSON records", () => {
  const parsed = parseSemgrepOutput(JSON.stringify({
    results: [{
      check_id: "javascript.lang.security.detect-object-injection",
      path: "src/app.ts",
      start: { line: 12, col: 3 },
      end: { line: 12, col: 20 },
      extra: { message: "User-controlled property access", severity: "WARNING", metadata: { cwe: ["CWE-094"] } },
    }],
    errors: [{ message: "one file skipped" }],
    paths: { scanned: ["src/app.ts"] },
  }));

  assert.equal(parsed.malformed, 0);
  assert.equal(parsed.observations.length, 2);
  assert.equal(parsed.observations[0].kind, "code_finding");
  assert.equal(parsed.observations[0].target, "src/app.ts:12");
  assert.equal(parsed.observations[0].confidence, "OBSERVED");
  assert.equal(parsed.observations[1].kind, "code_scan_summary");
  assert.match(parsed.notes.join(" "), /one file skipped/);

  const empty = parseSemgrepOutput("not-json");
  assert.equal(empty.observations.length, 0);
  assert.equal(empty.malformed, 1);
});

test("Semgrep has a read-only tool requirement and bounded schema", () => {
  assert.equal(SOURCE_TOOL_REQUIREMENTS.semgrep.tool, "semgrep");
  assert.deepEqual(SOURCE_TOOL_REQUIREMENTS.semgrep.versionArgs, ["--version"]);
  assert.equal(semgrepDriver.effects[0], "read");
  assert.equal(semgrepDriver.schema.additionalProperties, false);
  assert.deepEqual(semgrepDriver.schema.required, ["paths", "ruleSet"]);
});
