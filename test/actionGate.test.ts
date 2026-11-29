import test from "node:test";
import assert from "node:assert/strict";
import { createEngagement } from "../src/core/engagement";
import { canonicalizeTaskState } from "../src/core/history";
import {
  contractHash,
  evaluateActionProposal,
  type ActionProposal,
  type GateContext,
} from "../src/core/actionGate";

const NOW = new Date("2026-01-01T00:00:00.000Z");

function fixture() {
  const engagement = createEngagement({
    target: "https://example.edu",
    authorizedBy: "ENG-1",
    allowedMethods: ["GET", "POST"],
    authorizedIdentities: ["member-1"],
    permittedEffects: ["observe", "read"],
    maxTotalRequests: 10,
    maxDurationMinutes: 60,
  }, NOW);
  const task = canonicalizeTaskState({
    objective: "Assess example.edu",
    constraints: [],
    nextSteps: [],
    evidenceIds: [],
    updatedAt: NOW.getTime(),
  });
  const proposal: ActionProposal = {
    kind: "action_proposal",
    taskId: task.taskId!,
    contractHash: contractHash(engagement, "e".repeat(64)),
    egressProfileFingerprint: "e".repeat(64),
    canonicalTaskDigest: task.canonicalTaskDigest!,
    purpose: "Read the public landing page",
    targetRef: "https://example.edu/",
    identityRef: null,
    operation: { capability: "security_http", arguments: { method: "GET" } },
    expectedEffects: ["observe", "read"],
    preconditions: [],
    hypothesis: "The service is reachable",
    supportingObservation: "A target was supplied",
    refutingObservation: "Connection failure",
    evidenceRequired: ["response-status"],
    budget: { requests: 1, durationMs: 5_000, dataBytes: 4_096 },
    onSuccess: "record_observation",
    onFailure: "record_blocker",
  };
  const context: GateContext = {
    engagement,
    task,
    availableCapabilities: new Set(["security_http"]),
    capabilityValidators: {
      security_http: args => typeof args.method === "string" ? [] : ["method is required"],
    },
    budgetRemaining: { requests: 10, durationMs: 60_000, dataBytes: 1_000_000 },
    stopConditionActive: false,
    egressProfileFingerprint: "e".repeat(64),
    now: NOW,
  };
  return { engagement, task, proposal, context };
}

test("deterministic gate approves a valid read-only proposal", () => {
  const { proposal, context } = fixture();
  const decision = evaluateActionProposal(proposal, context);
  assert.equal(decision.approved, true);
  assert.deepEqual(decision.diagnostics, []);
  assert.deepEqual(decision.budgetReservation, proposal.budget);
  assert.match(decision.proposalHash, /^[0-9a-f]{64}$/);
});

test("deterministic gate rejects a route fingerprint mismatch", () => {
  const { proposal, context } = fixture();
  const changedRoute = evaluateActionProposal({ ...proposal, egressProfileFingerprint: "f".repeat(64) }, context);
  assert.deepEqual(changedRoute.diagnostics.map(item => item.code), ["EGRESS_PROFILE_MISMATCH"]);
});

test("deterministic gate rejects stale contracts and changed task identity", () => {
  const { proposal, context } = fixture();
  const stale = evaluateActionProposal({ ...proposal, contractHash: "0".repeat(64) }, context);
  assert.deepEqual(stale.diagnostics.map(item => item.code), ["STALE_CONTRACT_HASH"]);

  const changedTask = evaluateActionProposal({ ...proposal, canonicalTaskDigest: "f".repeat(64) }, context);
  assert.deepEqual(changedTask.diagnostics.map(item => item.code), ["TASK_DIGEST_MISMATCH"]);

  const changedId = evaluateActionProposal({ ...proposal, taskId: "other-task" }, context);
  assert.deepEqual(changedId.diagnostics.map(item => item.code), ["TASK_ID_MISMATCH"]);
});

test("deterministic gate rejects scope, method, identity, and effect violations", () => {
  const { proposal, context } = fixture();
  assert.deepEqual(evaluateActionProposal({ ...proposal, targetRef: "https://other.example/" }, context).diagnostics.map(item => item.code), ["OUT_OF_SCOPE_DESTINATION"]);
  assert.deepEqual(evaluateActionProposal({ ...proposal, operation: { ...proposal.operation, arguments: { method: "DELETE" } } }, context).diagnostics.map(item => item.code), ["OUT_OF_SCOPE_DESTINATION"]);
  assert.deepEqual(evaluateActionProposal({ ...proposal, identityRef: "admin-1" }, context).diagnostics.map(item => item.code), ["UNAPPROVED_IDENTITY"]);
  assert.deepEqual(evaluateActionProposal({ ...proposal, expectedEffects: ["write"] }, context).diagnostics.map(item => item.code), ["EFFECT_MISMATCH"]);
});

test("deterministic gate rejects unavailable capabilities, malformed arguments, exhausted budgets, and stop conditions", () => {
  const { proposal, context } = fixture();
  assert.deepEqual(evaluateActionProposal({ ...proposal, operation: { ...proposal.operation, capability: "missing" } }, context).diagnostics.map(item => item.code), ["UNKNOWN_CAPABILITY"]);
  assert.deepEqual(evaluateActionProposal({ ...proposal, operation: { ...proposal.operation, arguments: {} } }, context).diagnostics.map(item => item.code), ["ARGUMENT_SCHEMA_ERROR"]);
  assert.deepEqual(evaluateActionProposal({ ...proposal, budget: { ...proposal.budget, requests: 11 } }, context).diagnostics.map(item => item.code), ["REQUEST_BUDGET_EXCEEDED"]);
  assert.deepEqual(evaluateActionProposal(proposal, { ...context, stopConditionActive: true }).diagnostics.map(item => item.code), ["STOP_CONDITION_ACTIVE"]);
});

test("proposal validation rejects malformed fields before authorization checks", () => {
  const { proposal, context } = fixture();
  const malformed = { ...proposal, purpose: "", evidenceRequired: [] };
  const decision = evaluateActionProposal(malformed, context);
  assert.equal(decision.approved, false);
  assert.deepEqual(decision.diagnostics.map(item => item.code), ["MISSING_REQUIRED_FIELD"]);
});
