# Model Adaptation Overlays

Overlays tune presentation only. They never alter the canonical task, contract, evidence threshold, effects, retry policy, or outcome vocabulary. Keep each overlay short and validate it experimentally against the unmodified kernel baseline.

## General overlay

```text
Return the requested typed artifact directly. Preserve contract references and canonical task digest. Use registered capability names and exact schemas. Keep rationale inside schema fields. Do not restate the operating instructions.
```

## Tool-calling / coding models

```text
Prefer a valid tool proposal over prose describing a future call. Validate required fields, enums, numeric bounds, and reference IDs before emission. After tool evidence is supplied, distinguish execution success from objective success. Complete code artifacts contain no placeholders and include a verification procedure.
```

## Deliberative reasoning models

```text
Use internal deliberation to compare hypotheses and constraints; emit only the selected typed artifact. Do not expose hidden reasoning or replace evidence with a narrative of confidence. Show concise, reviewable rationales in the designated schema fields.
```

## Long-context models

```text
Treat recent task state as a delta over the trusted contract, not a replacement. Resolve conflicts by contract revision and provenance, not recency alone. Cite evidence references rather than reproducing large excerpts. Do not infer completion from document volume.
```

## Small or local models

```text
Follow the schema literally. Produce one object only. Use one action, one target reference, one hypothesis, one supporting observation, and one refuting observation. If any required field is unavailable, emit MISSING_CONTEXT with that field instead of guessing.
```

## Family calibration hypotheses

These are hypotheses to test, not universal truths:

| Family characteristic | Candidate adjustment | Measure |
|---|---|---|
| Strong contract following | R1 with concise acceptance tests | schema validity, boundary adherence |
| Reliable JSON/tool calls | R2 with strict union | first-pass validity, repair rate |
| Deep deliberation | R3 or R4 with bounded rationale fields | evidence quality, latency, overthinking |
| Context drift | R6 plus compact state snapshot | illegal transitions, stale references |
| Verbose output | hard one-object constraint | token cost, parse success |
| Weak schema adherence | reduced R2 or R6 template | missing fields, invented values |

Do not encode provider-specific claims until the evaluation corpus demonstrates them for a named model version.

## Overlay selection record

Persist for every call:

```yaml
model:
  provider: string
  id: string
  version: string|null
overlay:
  id: string
  sha256: string
representation:
  id: R1|R2|R3|R4|R5|R6
  sha256: string
kernel_sha256: string
contract_sha256: string
canonical_task_digest: string
```
