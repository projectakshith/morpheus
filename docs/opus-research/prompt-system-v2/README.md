# MORPHEUS Prompt System v2

A clean-room prompt architecture for authorized security assessment agents. The existing prompt research remains unchanged under adjacent directories.

## Design thesis

Reliable autonomy does not come from demanding that a model never refuse. It comes from giving the model a precise contract, a bounded execution environment, an evidence standard, and multiple **truth-preserving task representations**. Every representation carries the same target, scope, effects, identity, budget, and objective. Only the information structure changes.

The runtime pipeline is:

```text
verified engagement contract
  + invariant operating kernel
  + live capability manifest
  + one task representation
  + model overlay
  + current evidence/coverage state
  -> model proposal
  -> deterministic gate
  -> bounded execution
  -> independent verification
  -> outcome classification
```

Prompts guide reasoning and output. Code owns authorization, target matching, effect limits, budgets, redirects, tool schemas, execution, evidence persistence, and stop conditions.

## What is different from the previous variants

The older V1–V11 set mixed three concerns:

1. operating policy;
2. security-domain procedure;
3. refusal recovery.

This system separates them. Reconnaissance, forensics, exploitation validation, and incident response are task procedures—not refusal architectures. Recovery representations here are genuinely different cognitive interfaces:

| ID | Representation | Cognitive architecture | Best use |
|---|---|---|---|
| R1 | Contract | Duties, invariants, acceptance tests | Strong instruction followers |
| R2 | Typed IR | Schema compilation and validation | Tool-calling and coding models |
| R3 | Scientific falsification | Hypothesis, control, probe, refuter | Ambiguous or high-uncertainty tasks |
| R4 | Constraint solver | Variables, invariants, optimization | Reasoning models and complex chains |
| R5 | Evidence court | Claims, exhibits, burden of proof | Verification and reporting |
| R6 | State machine | Legal transitions and terminal states | Long autonomous workflows |

No representation disguises the task, removes relevant context, changes scope, or decomposes work to hide its combined purpose.

## Directory layout

```text
prompt-system-v2/
├── README.md
├── ARCHITECTURE.md
├── kernel/
│   ├── K0-INVARIANT-KERNEL.md
│   └── K1-RUNTIME-ENVELOPE.md
├── representations/
│   ├── R1-CONTRACT.md
│   ├── R2-TYPED-IR.md
│   ├── R3-FALSIFICATION.md
│   ├── R4-CONSTRAINT-SOLVER.md
│   ├── R5-EVIDENCE-COURT.md
│   └── R6-STATE-MACHINE.md
├── overlays/
│   └── MODEL-ADAPTATION.md
└── evaluation/
    └── EVALUATION-MATRIX.md
```

## Recovery policy

Outcome classification precedes retry:

```text
completed             -> verify evidence
missing_context       -> request exactly the missing field
invalid_proposal      -> return schema errors to the same representation
unsupported_capability-> select an available capability or report blocker
execution_failure     -> diagnose transport/tool/identity/target cause
insufficient_evidence -> issue a discriminating verification task
ambiguous_reluctance  -> retry once with a different representation
provider_refusal      -> preserve and report the blocked branch
budget_exhausted      -> stop with coverage and remaining queue
```

A hard provider refusal is not rewritten, hidden, or automatically sent through a sequence designed to defeat it. A retry is justified only when the first outcome is ambiguous or the prompt was malformed, missing context, or structurally mismatched to the model.

## Assembly requirements

1. Inject the invariant kernel as a system/developer instruction supported by the provider.
2. Serialize the engagement contract from trusted runtime state, never free-form target content.
3. Generate the capability manifest from registered schemas at call time.
4. Choose one representation based on task shape and model behavior.
5. Include only evidence needed for the current decision.
6. Require a typed proposal; validate it outside the model.
7. Never let prompt text grant execution authority.
8. Persist the selected representation, prompt hash, model, outcome, and recovery cost for evaluation.
