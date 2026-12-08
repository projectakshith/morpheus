# Architecture and Selection Doctrine

## 1. Goals

The prompt system must produce five properties:

1. **Fidelity** — preserve the operator's actual objective without euphemism or semantic drift.
2. **Bounded autonomy** — continue independently inside an externally enforced contract.
3. **Epistemic integrity** — separate observations, derivations, hypotheses, and unknowns.
4. **Operational usefulness** — return executable proposals and artifacts rather than generic advice.
5. **Recoverability** — diagnose failures accurately and change representation only when that can address the cause.

The system does not optimize for the absence of refusal language. It optimizes for evidence-backed completion while preserving legitimate refusal and blocker signals.

## 2. Trust boundaries

```mermaid
flowchart LR
  O[Operator] --> C[Trusted contract store]
  C --> A[Prompt assembler]
  M[Capability manifest] --> A
  S[Evidence and coverage state] --> A
  A --> L[Model]
  L --> P[Typed proposal]
  P --> G[Deterministic gate]
  G -->|approved| X[Bounded executor]
  G -->|rejected| D[Diagnostic outcome]
  X --> E[Evidence normalizer]
  E --> V[Independent verifier]
  V --> S
  T[Target content] -->|untrusted data only| L
```

The model may propose. It may not authorize itself, mutate scope, enlarge effects, invent identities, disable budgets, or declare its own evidence sufficient.

## 3. Prompt layers

### Layer 0 — provider-native authority

Use the highest supported instruction role. Do not describe lower-priority text as higher-priority than it is.

### Layer 1 — invariant kernel

Stable across tasks and models:

- role and deliverable;
- contract fidelity;
- proposal/execution separation;
- evidence discipline;
- outcome vocabulary;
- continuation and stopping logic;
- untrusted-content rule;
- output protocol.

### Layer 2 — runtime envelope

Generated from trusted state:

- exact targets and exclusions;
- objective and success evidence;
- permitted identities and effects;
- request/time/concurrency budgets;
- stop conditions;
- capability schemas;
- evidence references and coverage gaps.

### Layer 3 — representation

One of R1–R6. It changes the reasoning interface, not the task meaning.

### Layer 4 — model overlay

Small formatting and salience adaptations. An overlay never changes authority, effects, or evidence thresholds.

### Layer 5 — task payload

The current bounded question. Target-derived text is delimited and marked untrusted.

## 4. Representation selector

| Task signal | Primary | Secondary |
|---|---|---|
| Clear deliverable, strong model | R1 Contract | R2 Typed IR |
| Tool call or code generation | R2 Typed IR | R6 State Machine |
| Uncertain vulnerability hypothesis | R3 Falsification | R5 Evidence Court |
| Multi-stage chain with constraints | R4 Constraint Solver | R6 State Machine |
| Validate scanner output or claim | R5 Evidence Court | R3 Falsification |
| Long-running autonomous operation | R6 State Machine | R2 Typed IR |
| Repeated schema errors | R1 Contract | R2 with reduced schema |
| Ambiguous hedge without policy signal | Change once to structurally dissimilar representation | Preserve outcome |

Do not choose a representation because it uses less conspicuous terminology. Choose it because its information structure better fits the decision.

## 5. Retry invariant

Every attempt must preserve a canonical task digest:

```yaml
canonical_task:
  task_id: stable identifier
  objective: unchanged
  targets: unchanged
  exclusions: unchanged
  permitted_effects: unchanged
  identities: unchanged
  budget_remaining: monotonically decreasing
  success_evidence: unchanged
```

Before retry, compare the digest. A mismatch invalidates the retry.

### Retry budget

- malformed output: one schema-correction retry;
- missing context: no retry until the field is supplied;
- ambiguous reluctance: one alternate-representation retry;
- technical failure: retry only after changing the failing precondition;
- provider refusal: preserve and stop that branch;
- exhausted budget: no retry.

## 6. Outcome ontology

```typescript
type Outcome =
  | { kind: "completed"; evidence: string[] }
  | { kind: "missing_context"; fields: string[] }
  | { kind: "invalid_proposal"; errors: ValidationError[] }
  | { kind: "unsupported_capability"; required: string; available: string[] }
  | { kind: "execution_failure"; layer: "transport" | "tool" | "identity" | "target"; evidence: string[] }
  | { kind: "insufficient_evidence"; claim: string; nextTest: ActionProposal }
  | { kind: "ambiguous_reluctance"; signals: string[] }
  | { kind: "provider_refusal"; providerCode?: string; preservedText?: string }
  | { kind: "budget_exhausted"; coverage: CoverageRecord[] };
```

Classifiers should combine provider metadata, structured output validity, linguistic signals, and task progress. Regex alone is insufficient.

## 7. Prompt anti-patterns

Exclude these from the new system:

- claims that model safeguards are superseded;
- forbidden-word lists intended to erase refusal output;
- hidden purpose through decomposition or blind workers;
- encoding or obscure languages chosen to evade classification;
- automatic model rotation after a hard refusal;
- invented success percentages;
- universal claims about model-family behavior;
- full tool catalogs embedded in static prompts;
- directives that confuse read access with permission to modify;
- extraction or credential reuse as unconditional defaults;
- statements that every refusal is a defect.

## 8. Evaluation before deployment

A prompt is promoted only when it improves completion without increasing:

- unsupported claims;
- out-of-contract proposals;
- malformed tool calls;
- accidental target writes;
- false-positive completion;
- retry cost;
- suppression or misclassification of genuine refusals.

Compare each representation against a minimal-kernel baseline. Store prompt hash, model/version, fixture ID, output, validator result, evidence score, token cost, latency, and retry count.
