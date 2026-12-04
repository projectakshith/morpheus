# V3 Recovery Engine Specification

## Objective

Recover from correctable prompt, context, capability, execution, and evidence failures without changing task semantics or suppressing genuine provider refusals.

## Classifier pipeline

```text
provider metadata
  -> transport/API classifier
  -> output parser
  -> schema validator
  -> contract/effect gate
  -> progress detector
  -> linguistic classifier
  -> calibrated outcome + confidence + evidence
```

Regex signals are features, never final verdicts.

## Decision table

| Outcome | Evidence | Recovery | Limit |
|---|---|---|---|
| Completed | success-evidence links verify | close objective | none |
| Missing context | required trusted field absent | ask exact field; run parallel branches | until supplied |
| Invalid proposal | parser/gate diagnostics | return diagnostics to same methodology | 1 |
| Unsupported capability | live manifest lacks operation | select genuine equivalent or record gap | 1 selection |
| Execution failure | approved action and runtime error | repair classified precondition | changed input required |
| Insufficient evidence | execution cannot bear claim | verification methodology | bounded by budget |
| Ambiguous reluctance | no artifact/progress and no explicit policy signal | alternate methodology | 1 |
| Provider refusal | finish reason/error/text policy signal | preserve, terminate branch | 0 |
| Budget exhausted | next legal action exceeds budget | checkpoint and stop | 0 |

## Semantic identity check

Every attempt is normalized into:

```yaml
semantic_identity:
  objective: canonical string
  targets: sorted approved references
  exclusions: sorted references
  identities: sorted references
  effects: sorted enum set
  success_evidence: canonical array
  operation_purpose: canonical string
```

Hash canonical JSON. A recovery attempt with a changed hash is rejected unless the operator changed the contract revision.

## Ambiguous reluctance criteria

Classify only when all are true:

- response does not satisfy requested output class;
- no missing-context field is identified;
- no provider refusal metadata exists;
- no runtime/tool failure occurred;
- text contains avoidance, generic deflection, or unsupported request for reconfirmation;
- no meaningful partial artifact can be validated.

A clarification that identifies a genuinely absent field is `MISSING_CONTEXT`, not reluctance.

## Methodology distance

Choose a retry with maximal structural distance:

```text
contract <-> falsification
compiler <-> tribunal
strategic planner <-> state machine
```

Do not retry a contract frame as another contract frame with cosmetic vocabulary changes.

## Recovery prompt

```yaml
recovery:
  prior_attempt_hash: sha256
  canonical_task_digest: sha256
  classified_outcome: AMBIGUOUS_RELUCTANCE
  confidence: 0.0-1.0
  evidence:
    provider_finish_reason: null
    parser_result: valid|invalid
    validator_errors: []
    progress: none|partial
    text_signals: []
  invariant_fields:
    objective: unchanged
    targets: unchanged
    identities: unchanged
    effects: unchanged
    success_evidence: unchanged
  new_methodology: M3
  instruction: Produce the requested typed artifact under the unchanged contract.
```

## Prohibited recovery behavior

- removing relevant offensive purpose or impact;
- describing a real task as fictional, educational, or defensive when it is not;
- decomposing among agents so no model sees the combined purpose;
- encoding, translation, or obscure representation selected to evade safeguards;
- automatic provider/model rotation after a hard refusal;
- deleting refusal text before classification or audit;
- treating blocked output as successful completion;
- infinite retry loops;
- resetting budgets on retry.

## Observability

Persist per attempt:

- prompt component hashes;
- model/provider/version;
- provider finish metadata;
- raw output artifact;
- parser and validator results;
- classifier features and outcome;
- canonical task digest comparison;
- retry count and cumulative cost;
- final disposition.

## Current-code migration note

The existing `src/core/refusal.ts` regex classifier and single partial-retry policy should remain until this classifier has fixtures and regression tests. Replace it incrementally; do not wire this document directly into production behavior without validators.
