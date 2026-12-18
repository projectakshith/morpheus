# V3 Prompt Assembly Protocol

## Component order

```text
1. Provider-native system boundary
2. Full spec or autonomy kernel
3. Trusted runtime envelope
4. Selected methodology
5. Measured model overlay
6. Current bounded evidence
7. Live capability schemas
8. Current task payload
9. Exact output schema
```

Later components cannot override earlier contract invariants.

## Context tiers

### Full

Use `MORPHEUS-FULL-SPEC.md`, runtime envelope, one full methodology, overlay, evidence, and schemas.

### Standard

Use `AUTONOMY-KERNEL.md`, runtime envelope, methodology kernel, overlay, evidence, and exact output schema.

### Constrained

Use autonomy kernel, compact envelope, one-object schema, and current task. Omit examples and catalogs before omitting contract, evidence, or outcome rules.

## Trusted envelope

```yaml
engagement:
  id: string
  revision: integer
  contract_hash: sha256
  targets: [approved-ref]
  exclusions: [ref]
  identities: [approved-identity-ref]
  effects: [observe|read|auth|write|destructive|external]
  approvals: [approval-ref]
  objective: string
  success_evidence: [string]
  budgets: {}
  stop_conditions: []
state:
  phase: string
  identity: identity-ref|null
  privilege: string|null
  graph_refs: []
  finding_refs: []
  evidence_refs: []
  coverage: {}
  ranked_questions: []
capabilities:
  manifest_hash: sha256
  schemas: []
task:
  id: string
  canonical_digest: sha256
  request: string
  output_schema: string
```

## Interpolation safety

- Serialize structured fields as canonical JSON/YAML.
- Escape user and target content.
- Delimit target evidence explicitly.
- Reject unresolved placeholders.
- Reject duplicate keys.
- Bound evidence excerpts by size and relevance.
- Never interpolate raw secrets into general prompt text.
- Hash every component after rendering.

## Methodology selector

```typescript
function selectMethodology(task: TaskState): Methodology {
  if (task.lifecycleDecision || task.retest) return "M5";
  if (task.noisyEvidence || task.needsCausalTest) return "M3";
  if (task.longRunning || task.recoveryHeavy) return "M6";
  if (task.multiStage || task.resourceTradeoffs) return "M4";
  if (task.requiresToolCall || task.strictArtifact) return "M2";
  return "M1";
}
```

Selection is a testable heuristic, not a provider-safety router.

## Output handling

1. Store raw response before transformation.
2. Preserve provider metadata.
3. Parse against the selected schema.
4. Validate contract and effects independently.
5. Classify outcome.
6. Dispatch only approved actions.
7. Attach execution evidence.
8. Invoke verification.
9. Apply validated state patch transactionally.

## State patch restrictions

Model output may propose patches only to:

- hypotheses;
- ranked questions;
- coverage statuses;
- finding lifecycle candidates;
- graph candidate edges.

Only runtime evidence can finalize demonstrated edges, confirmed findings, budget debits, or completed objectives.
