import test from "node:test";
import assert from "node:assert/strict";
import { searchAdvisories, createQueryCveTool } from "../../src/tools/cve";

test("searchAdvisories finds CVEs by query or component", () => {
  const springMatches = searchAdvisories("Spring4Shell");
  assert.equal(springMatches.length, 1);
  assert.equal(springMatches[0].cveId, "CVE-2022-22965");
  assert.equal(springMatches[0].severity, "CRITICAL");
  assert.ok(springMatches[0].prerequisites.some((p) => p.includes("WAR")));

  const apacheMatches = searchAdvisories("traversal", "apache");
  assert.ok(apacheMatches.length >= 2);
  assert.ok(apacheMatches.some((m) => m.cveId === "CVE-2021-41773"));
});

test("query_cve tool formats advisory preconditions cleanly", async () => {
  const tool = createQueryCveTool();
  const output = await tool.execute({ query: "Log4Shell" });
  assert.match(String(output), /CVE-2021-44228/);
  assert.match(String(output), /JNDI lookup/);
  assert.match(String(output), /Required Preconditions:/);

  const missing = await tool.execute({ query: "nonexistent-fake-cve" });
  assert.match(String(missing), /No match in the limited offline catalog/);
  assert.match(String(missing), /does not establish whether a vulnerability exists/);
});
