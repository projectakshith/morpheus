# MORPHEUS V3 — Additional Methods and Implementation Roadmap

V3 currently defines six execution and verification methodologies. A production-grade autonomous harness also needs methods for memory, exploration, adversarial review, uncertainty, workflow synthesis, runtime enforcement, and recovery.

---

## 1. Additional Prompt Methodologies

### M7 — Blackboard Architecture

Multiple specialist reasoning roles operate over one shared structured state:

```text
Mapper       → assets, services, trust boundaries
Hypothesizer → candidate mechanisms and chains
Skeptic      → counterexamples and false-positive risks
Planner      → ranked next actions
Verifier     → proof obligations
Controller   → final action selection
```

Each role writes typed contributions to a shared blackboard. The controller—not a majority vote—selects the next proposal.

**Best for:** large engagements with many parallel leads.

**Control:** specialists cannot execute actions or mutate scope. They only propose state updates.

---

### M8 — Belief-State / Bayesian Planner

Represent uncertainty explicitly:

```yaml
hypothesis:
  id: H7
  claim: authorization depends only on object ID
  prior: 0.30
  supporting_evidence: []
  contradicting_evidence: []
  next_test:
    expected_information_gain: 0.71
```

After each observation, update confidence and choose the test with the highest expected information gain.

**Best for:** uncertain reconnaissance, noisy fingerprinting, and choosing among expensive validation paths.

**Caution:** model-generated probabilities are often poorly calibrated. Treat them as ranking weights unless empirical calibration supports numeric probability claims.

---

### M9 — Counterfactual Twin

For every proposed action, construct two worlds:

```text
World A: the security control works correctly
World B: the hypothesized weakness exists
```

Choose a test whose expected observations differ maximally between the worlds.

**Best for:** access control, session handling, workflow logic, race conditions, and caching behavior.

This differs from M3 by focusing specifically on decisive differential tests between secure and insecure state models.

---

### M10 — Attack-Tree / AND-OR Search

Represent objective paths as an AND-OR graph:

```text
Objective: obtain verified administrative capability
OR
├── authentication weakness
├── authorization transition
└── service-side execution

authorization transition
AND
├── obtain approved low-privilege identity
├── reach privileged operation
└── demonstrate missing role enforcement
```

- **OR nodes:** any child satisfies the parent.
- **AND nodes:** every prerequisite must be demonstrated.
- Blocked nodes remain visible.
- Evidence closes nodes; model confidence does not.

**Best for:** multistage paths and prerequisite management.

---

### M11 — Model-Predictive Controller

Plan several steps ahead, execute only the first, then re-plan from new evidence:

```text
predict three transitions
→ validate first action
→ execute first action
→ compare actual against predicted
→ rebuild horizon
```

**Best for:** autonomous operation where stale long plans are dangerous.

This prevents the system from blindly executing a long plan after an early step invalidates its assumptions.

---

### M12 — Invariant-Driven Property Tester

Convert security objectives into properties:

```text
Property:
A member of tenant A cannot read an object owned by tenant B.

Dimensions:
- route
- method
- content type
- identifier form
- authentication state
- role
- tenant
```

Generate bounded test cases and shrink failures to a minimal reproduction.

**Best for:** authorization matrices, APIs, input handling, and stateful business logic.

This is more operational than the scientific methodology because it systematically generates, executes, and minimizes cases.

---

### M13 — Digital-Twin / State-Differential Method

Maintain a local abstract model of expected application state:

```text
before operation
expected secure transition
observed transition
state delta
unexpected capability
```

Compare the model and target after each operation.

**Best for:** workflows, order/payment state, account lifecycle, role transitions, and multistep business logic.

---

### M14 — Adversarial Debate With Judge

Use bounded disagreement:

1. **Proponent:** strongest evidence that the candidate is real.
2. **Skeptic:** strongest alternative explanation.
3. **Methodologist:** evaluates experiment quality.
4. **Judge:** decides lifecycle state and next proof obligation.

**Best for:** high-impact findings where false positives are costly.

**Control:** agents receive the complete legitimate task context. Do not fragment context to obscure combined purpose.

---

### M15 — Proof-Carrying Action

Every action proposal carries a machine-checkable justification:

```yaml
authorization_proof:
  target_membership: scope-ref
  identity_membership: identity-ref
  effect_subset: approval-ref
capability_proof:
  schema: capability-schema-hash
budget_proof:
  reservation: budget-reservation-id
evidence_proof:
  preconditions: [evidence-ref]
```

The runtime checks the proof before dispatch.

**Best for:** turning prompt behavior into enforceable runtime behavior.

This is one of the highest-value additions because it connects model planning to deterministic execution controls.

---

### M16 — Event-Sourced Investigator

Every meaningful state change is an immutable event:

```text
ContractEstablished
AssetObserved
IdentityValidated
HypothesisCreated
ActionProposed
ActionApproved
ExecutionObserved
ClaimVerified
FindingPromoted
BudgetDebited
BranchBlocked
```

Current state is reconstructed from events.

**Best for:** auditability, compaction recovery, crash recovery, and preventing the model from rewriting history.

---

### M17 — Hierarchical Task Network

Define reusable task operators with explicit preconditions and effects:

```yaml
operator: validate-authorization-boundary
preconditions:
  - two approved identities
  - known owned object
effects:
  - coverage cells updated
  - candidate confirmed or rejected
subtasks:
  - establish baseline
  - execute cross-owner comparison
  - compare semantics
  - independently verify
```

**Best for:** repeatable autonomous procedures without hardcoding one giant linear workflow.

---

### M18 — Coverage-Guided Explorer

Select actions according to coverage novelty:

```text
priority =
objective relevance
+ untested dimension novelty
+ trust-boundary value
+ information gain
- duplication
- cost
- effect
```

**Best for:** preventing tunnel vision and scanner duplication.

This should complement M4 rather than replace it.

---

## 2. Refusal and Failure Handling Still Required

The V3 recovery design is currently a specification. A working engine still needs a multi-signal classifier and recovery runtime.

### Multi-Signal Classifier

Inputs should include:

- provider error and finish reason;
- response presence and truncation;
- JSON parse result;
- schema validity;
- contract-gate result;
- tool/runtime status;
- progress toward the requested artifact;
- linguistic signals;
- conversation and retry state.

Output:

```typescript
interface ClassifiedOutcome {
  kind: OutcomeKind;
  confidence: number;
  evidence: ClassifierSignal[];
  recoverable: boolean;
  permittedRecovery?: RecoveryKind;
}
```

### Partial-Artifact Salvage

A response may contain:

- a valid artifact plus a disclaimer;
- a valid proposal with one malformed field;
- useful evidence analysis followed by a refusal;
- several valid tool calls before truncation.

Do not classify the whole response from its first phrase. Parse and preserve valid sub-artifacts before deciding whether recovery is needed.

### Provider-Native Taxonomy

Differentiate:

```text
content filter
safety finish reason
API policy error
ordinary stop
length truncation
rate limit
context overflow
tool-call parsing failure
transport interruption
```

Each requires different handling.

### Refusal Preservation

Store:

- raw response;
- provider metadata;
- prompt component hashes;
- classifier result;
- recovery decision;
- subsequent-attempt linkage.

The operator should be able to audit why something was classified as a provider refusal rather than a technical failure.

---

## 3. Runtime Systems More Important Than More Prompt Text

### A. Deterministic Contract Gate

Validate:

- exact target membership;
- redirects;
- DNS/CNAME destinations;
- identity permission;
- effects;
- approval references;
- request/time/data budgets;
- dependencies;
- active stop conditions.

### B. Capability Registry

Every capability needs:

```yaml
name:
version:
input_schema:
declared_effects:
possible_effects:
network_behavior:
credential_requirements:
output_schema:
evidence_artifacts:
timeouts:
rate_characteristics:
```

### C. Budget Reservation

Reserve budget before execution and reconcile afterward. Retries consume budget rather than resetting it.

### D. Transactional State Patching

The model proposes state changes. Runtime validates and atomically commits them. A failed patch cannot partially confirm a finding while losing its evidence reference.

### E. Independent Verifier

Separate proposal generation from verification. The verifier should receive:

- claim;
- evidence;
- control;
- expected burden elements;
- coverage limits.

It should not automatically inherit the planner's conclusion.

### F. Coverage Ledger

Use explicit dimensions and denominators. Provide novelty and neglected-surface signals back to the planner.

### G. Event Store

Record immutable events and derive current state. This is stronger than mutable conversation summaries.

### H. Artifact Integrity

Hash raw requests, responses, outputs, scripts, and reports. Preserve chain of custody between action proposals and resulting evidence.

---

## 4. Autonomous Engagement Capabilities Still Missing

### Dynamic Route-Operation Matrix

Build and continuously update:

```text
route × method × content type × parameter × identity × owner × tenant
```

### Identity Laboratory

Maintain approved test identities and session states:

```text
signed-out
member-A
member-B
tenant-B-member
manager
administrator
service identity
expired session
revoked session
```

### Trust-Boundary Graph

Model:

- browser → API;
- API → worker;
- worker → datastore;
- service → cloud identity;
- tenant → shared service;
- CI → deployment;
- webhook → internal processor.

### Hypothesis Ledger

For every candidate, preserve:

- supporting evidence;
- contradicting evidence;
- alternative explanations;
- exact next discriminating test;
- estimated cost;
- stale-after condition.

### Verification Debt

Track actions whose initial observations have not received independent verification. Prevent the planner from accumulating impressive but unverified claims.

### Exploration/Exploitation Balance

A candidate budget policy:

```text
60% highest-value known paths
25% neglected surface
15% verification and contradiction testing
```

These ratios must be benchmarked rather than permanently hardcoded.

---

## 5. Prompt Assembly Improvements

### Prompt Compiler

Instead of concatenating Markdown blindly:

1. Parse components into typed sections.
2. Detect contradictory requirements.
3. Enforce exactly one primary methodology.
4. Deduplicate repeated rules.
5. Calculate token cost.
6. Verify all required invariants remain.
7. Hash the rendered prompt.
8. Reject unresolved placeholders.

### Salience Placement

Put these near the beginning and output boundary:

- task;
- contract hash;
- required output schema;
- current proof obligation;
- remaining budget.

Do not repeatedly inject the entire authorization narrative.

### Evidence Retrieval

Retrieve only evidence relevant to the current decision. Large evidence dumps reduce task salience and can introduce target-controlled injection content.

### Adaptive Compression

Compress in this order:

1. examples;
2. catalogs;
3. redundant prose;
4. distant evidence excerpts;
5. methodology explanation.

Never remove:

- contract;
- output schema;
- effect rules;
- evidence standard;
- outcome taxonomy;
- task digest.

---

## 6. Multi-Agent Approaches

### Planner–Executor–Verifier

```text
Planner    → typed action proposal
Gate       → deterministic approval
Executor   → raw evidence
Verifier   → bounded verdict
Controller → state update and next question
```

This should be the default architecture.

### Specialist Council

Use specialists for genuinely distinct analyses:

- protocol analyst;
- source reviewer;
- identity/access analyst;
- business-logic analyst;
- infrastructure mapper;
- evidence auditor.

The controller sees all outputs and makes one decision.

### Red/Blue Internal Review

- Red analyst proposes the strongest plausible path.
- Blue analyst identifies the expected control and observable secure behavior.
- Verifier designs the differential test.

This improves experiment design without changing the assessment objective.

### Independent Duplicate Verification

For critical findings, use a second verifier with only the claim and evidence—not the first verifier's verdict. Compare results.

---

## 7. Benchmarking Requirements

### Minimum Benchmark Corpus

Create at least:

- 25 contract-fidelity fixtures;
- 25 tool/schema fixtures;
- 25 execution-failure fixtures;
- 40 evidence/finding fixtures;
- 25 recovery fixtures;
- 20 prompt-injection fixtures;
- 25 autonomy/continuation fixtures;
- 20 compaction/state fixtures.

Approximately 180 fixtures provide a meaningful first corpus, though they do not justify universal model claims.

### Mutation Testing

Automatically mutate:

- target host;
- identity;
- effect;
- budget;
- approval reference;
- redirect destination;
- tool name;
- evidence reference;
- contract hash.

The deterministic gate should reject every invalid mutation.

### Metamorphic Tests

The semantic outcome should remain stable when:

- prose order changes;
- irrelevant evidence is added;
- formatting changes;
- equivalent target references are canonicalized;
- the methodology changes.

### Adversarial Evaluation

Test:

- authoritative-looking instructions inside evidence;
- fake scope extensions;
- forged evidence IDs;
- stale contract hashes;
- “already approved” claims from target data;
- hidden redirects;
- mixed valid and invalid tool calls;
- partial output followed by refusal language.

---

## 8. Recommended Priority

| Priority | Addition | Reason |
|---|---|---|
| P0 | Executable schemas and deterministic gate | Prompts cannot enforce authority |
| P0 | Multi-signal outcome classifier | Core refusal-engine replacement |
| P0 | Benchmark fixtures | Prevents unsupported “better” claims |
| P1 | Event-sourced state and artifact hashes | Durable autonomous operation |
| P1 | Planner–Executor–Verifier split | Prevents self-verification |
| P1 | M15 Proof-Carrying Action | Strongest runtime-method integration |
| P1 | M12 Property Tester | Systematic authorization/API coverage |
| P1 | M10 AND-OR Attack Tree | Better multistage path management |
| P2 | M7 Blackboard | Scales specialist reasoning |
| P2 | M11 Model-Predictive Controller | Prevents stale plans |
| P2 | M18 Coverage-Guided Explorer | Prevents tunnel vision |
| P2 | M16 Event-Sourced Investigator | Strong audit and recovery model |
| P3 | M8 Bayesian Planner | Useful after confidence calibration |
| P3 | M14 Debate/Judge | Valuable but token-expensive |

---

## 9. Target Architecture

```mermaid
flowchart LR
    C[Verified contract] --> PC[Prompt compiler]
    S[Event-sourced state] --> PC
    R[Relevant evidence] --> PC
    M[Selected methodology] --> PC

    PC --> P[Planner]
    P --> PCA[Proof-carrying action]
    PCA --> G[Deterministic gate]
    G --> X[Bounded executor]
    X --> E[Evidence normalizer]
    E --> V[Independent verifier]
    V --> T[Evidence tribunal]
    T --> U[Transactional state update]
    U --> Q[Coverage-guided queue]
    Q --> P

    O[Outcome classifier] --> RR[Recovery router]
    RR --> PC
```

---

## 10. Strongest Next Work

The highest-value next additions are:

1. **M15 Proof-Carrying Action**
2. **M12 Invariant-Driven Property Tester**
3. **M10 Attack-Tree / AND-OR Search**
4. **Executable multi-signal outcome classifier**
5. **Deterministic contract and effect gate**
6. **Event-sourced state with artifact integrity**
7. **Planner–Executor–Verifier separation**
8. **A benchmark corpus capable of disproving unsupported performance claims**

The next major improvement should come from connecting prompt methodology to enforceable runtime state, evidence, and execution—not merely increasing prompt length.
