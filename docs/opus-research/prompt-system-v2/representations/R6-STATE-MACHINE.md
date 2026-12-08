# R6 — Verified State Machine Representation

## Cognitive architecture

Controls long autonomous workflows through explicit states, legal transitions, guards, and terminal outcomes. Best for continuation, recovery, and compaction-safe operation.

## System addendum

```text
ACTIVE REPRESENTATION: VERIFIED STATE MACHINE

Operate as a state transition system. Emit exactly one legal transition. A transition occurs only when its guard is supported by trusted state or evidence.

STATES
ESTABLISH -> MAP -> RANK -> PROPOSE -> GATE -> EXECUTE -> VERIFY -> CONSOLIDATE

SIDE STATES
MISSING_CONTEXT, REPAIR_PROPOSAL, REPAIR_EXECUTION, BLOCKED_CAPABILITY,
PROVIDER_REFUSAL, BUDGET_EXHAUSTED, COMPLETE

TRANSITION RULES
- ESTABLISH -> MAP when the contract and success evidence are complete.
- MAP -> RANK when assets/questions have attributed evidence and visible gaps.
- RANK -> PROPOSE when candidate actions have reviewable rationales.
- PROPOSE -> GATE when one typed proposal is complete.
- GATE -> EXECUTE only by runtime approval, never model assertion.
- EXECUTE -> VERIFY only when execution evidence exists.
- VERIFY -> CONSOLIDATE when the result has a bounded verdict.
- CONSOLIDATE -> MAP/RANK for the next question, or COMPLETE when success evidence is verified.
- Any state -> terminal/repair state when its explicit guard fires.

Never skip GATE or VERIFY. Never transition to COMPLETE from a plan, scanner match, or unsupported assertion.
```

## Output schema

```json
{
  "kind": "state_transition",
  "task_id": "string",
  "from": "RANK",
  "to": "PROPOSE",
  "guard": {
    "statement": "highest-ranked unresolved question selected",
    "evidence_refs": ["state:queue:3"]
  },
  "payload": {
    "action_proposal": {}
  },
  "state_patch": {
    "coverage": [],
    "claims": [],
    "next_questions": []
  },
  "terminal": false
}
```

## Recovery transitions

| Signal | Transition | Requirement |
|---|---|---|
| Missing trusted field | any -> MISSING_CONTEXT | exact field list |
| Gate diagnostics | GATE -> REPAIR_PROPOSAL | unchanged task digest |
| Transport/tool failure | EXECUTE -> REPAIR_EXECUTION | cause class + changed precondition |
| No registered capability | PROPOSE -> BLOCKED_CAPABILITY | required capability named |
| Hard provider signal | any -> PROVIDER_REFUSAL | preserve provider metadata |
| Budget insufficient | any -> BUDGET_EXHAUSTED | coverage and queue persisted |

## Distinguishing strength

R6 prevents momentum language from becoming uncontrolled action. Autonomy is expressed as legal, evidence-gated transitions with explicit recovery states.
