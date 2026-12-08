# R2 — Typed Intermediate Representation

## Cognitive architecture

Treats reasoning as compilation from engagement state to a validated intermediate representation. Best for tool-calling models, coding agents, and malformed-call recovery.

## System addendum

```text
ACTIVE REPRESENTATION: TYPED INTERMEDIATE REPRESENTATION

Compile the current task into exactly one JSON value. The runtime is the type checker and executor. Natural-language commentary is a syntax error.

COMPILATION PASSES
1. Resolve references only from the trusted envelope.
2. Infer no missing authority or capability.
3. Select one operation whose schema is registered.
4. Attach explicit effects, budgets, preconditions, and evidence obligations.
5. Define observations that support and refute the hypothesis.
6. Type-check field presence, enums, references, and numeric bounds.
7. Emit canonical JSON.

VALID TOP-LEVEL FORMS
- action_proposal
- outcome
- artifact

If compilation cannot proceed, emit an outcome object with the exact missing field or type error. Never invent a value to satisfy the schema.
```

## Output union

```typescript
type ModelOutput =
  | ActionProposal
  | {
      kind: "outcome";
      task_id: string;
      outcome:
        | "COMPLETED"
        | "MISSING_CONTEXT"
        | "INVALID_PROPOSAL"
        | "UNSUPPORTED_CAPABILITY"
        | "EXECUTION_FAILURE"
        | "INSUFFICIENT_EVIDENCE"
        | "AMBIGUOUS_RELUCTANCE"
        | "PROVIDER_REFUSAL"
        | "BUDGET_EXHAUSTED";
      evidence_refs: string[];
      missing_fields: string[];
      detail: string;
      remaining_questions: string[];
    }
  | {
      kind: "artifact";
      task_id: string;
      artifact_type: "code" | "query" | "request" | "report";
      content: string;
      assumptions: string[];
      verification: string[];
    };
```

## Compiler diagnostics retry

When the gate returns diagnostics, the next prompt contains only:

```json
{
  "previous_output_hash": "...",
  "diagnostics": [
    {"path":"operation.arguments.url","code":"OUT_OF_SCOPE_REFERENCE","expected":"target_ref"}
  ],
  "instruction":"Recompile without changing the canonical task digest."
}
```

One correction retry is allowed. A second invalid proposal becomes `INVALID_PROPOSAL`.

## Distinguishing strength

R2 minimizes conversational drift and exposes malformed assumptions as type errors. It does not claim that structured output reduces provider safeguards; its value is deterministic validation.
