import assert from "node:assert/strict";
import { test } from "node:test";
import { createFieldGuideTool, playbookHint, readPlaybook } from "../src/security/playbooks/index";
import { emptySecurityState } from "../src/core/securityState";
import { createTools } from "../src/tools/index";
import { beginSecuritySession, deactivateSecuritySession } from "../src/core/securitySession";

test("field guide loads every chapter and rejects unknown sections", async () => {
  const full = await readPlaybook("full");
  assert.match(full, /Morpheus Offensive Security Roadmap/);
  assert.match(full, /campaign tree/i);
  assert.match(full, /coverage denominators/i);
  for (const chapter of ["behavior", "contract", "doctrine", "doors", "exfil", "backdoor", "secrets", "evidence", "status"]) {
    assert.match(await readPlaybook(chapter), /^# /);
  }
  await assert.rejects(readPlaybook("nonexistent"), /Unknown field guide/);
  await assert.rejects(readPlaybook("../package.json"), /traversal not allowed/);
  const result = await createFieldGuideTool().execute({ section: "doors" });
  assert.match(String(result), /Entry Points/);

  // Hierarchical domain guides
  const webMap = await readPlaybook("web/map");
  assert.match(webMap, /Layer 1: Surface Observation/);
  const express = await readPlaybook("web/express");
  assert.match(express, /Node\.js & Express/);
  const sqli = await readPlaybook("vulns/sqli");
  assert.match(sqli, /Database Query Injection Branch/);
  assert.match(sqli, /least costly discriminator/);
  const ssrf = await readPlaybook("vulns/ssrf");
  assert.match(ssrf, /Server-Side Request Forgery Branch/);
  assert.match(ssrf, /No callback: inconclusive/);
  const idor = await readPlaybook("vulns/idor");
  assert.match(idor, /Object Authorization Branch/);
  assert.match(idor, /Owner control/);
  const api = await readPlaybook("api/rest-graphql");
  assert.match(api, /API Branch/);
  assert.match(api, /coverage matrix/i);
  const network = await readPlaybook("network/surface");
  assert.match(network, /Network Surface Discovery/);
  const privesc = await readPlaybook("system/privesc");
  assert.match(privesc, /Host & Local System Privilege Escalation/);
  const cloud = await readPlaybook("cloud/infra");
  assert.match(cloud, /Cloud Infrastructure & Container Security/);
});

test("prompt hint counts only evidence references in the current ledger", () => {
  assert.match(playbookHint(null), /evidence-refs="0"/);
  const state = emptySecurityState("current-engagement");
  state.cases.push({
    id: "c1", hypothesis: "test", asset: "fixture", method: "GET", path: "/",
    identity: "guest", expected: "none", observed: "none", status: "planned",
    evidenceRefs: ["evidence/a", "evidence/b"], updatedAt: new Date().toISOString(),
  });
  assert.match(playbookHint(state), /evidence-refs="2"/);
  assert.match(playbookHint(state), /field_guide\(full\)/);
  assert.match(playbookHint(state), /api\/rest-graphql/);
});

test("field guide exists only in active security sessions", () => {
  deactivateSecuritySession();
  assert.equal(createTools().field_guide, undefined);
  try {
    beginSecuritySession();
    assert.ok(createTools().field_guide);
  } finally {
    deactivateSecuritySession();
  }
});
