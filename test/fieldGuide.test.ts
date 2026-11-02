import assert from "node:assert/strict";
import { test } from "node:test";
import { createFieldGuideTool, playbookHint, readPlaybook } from "../src/security/playbooks/index";
import { emptySecurityState } from "../src/core/securityState";
import { createTools } from "../src/tools/index";
import { beginSecuritySession, deactivateSecuritySession } from "../src/core/securitySession";

test("field guide loads every chapter and rejects unknown sections", async () => {
  const full = await readPlaybook("full");
  assert.match(full, /Morpheus Security Field Guide/);
  for (const chapter of ["behavior", "contract", "doctrine", "doors", "exfil", "backdoor", "secrets", "evidence", "status"]) {
    assert.match(await readPlaybook(chapter), /^# /);
  }
  await assert.rejects(readPlaybook("nonexistent"), /Unknown field guide/);
  const result = await createFieldGuideTool().execute({ section: "doors" });
  assert.match(String(result), /Entry Points/);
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
