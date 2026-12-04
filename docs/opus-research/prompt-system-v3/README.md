# MORPHEUS Prompt System v3

Production-oriented prompt and control-plane specification for an autonomous authorized-security harness.

V3 preserves the existing prompt suites and V2. It replaces the idea of “one giant refusal prompt” with a complete operational constitution plus independently usable cognitive methodologies, a deterministic runtime envelope, typed actions, evidence gates, and bounded recovery.

## Core doctrine

- The model acts with initiative inside a verified engagement contract.
- The model does not repeatedly ask for permission already represented by that contract.
- Prompts never create authorization; the runtime contract does.
- Proposals and actual execution are separate states.
- Every claim has provenance and a lifecycle state.
- A blocked action does not block parallel valid work.
- Technical failures, missing context, unsupported capabilities, negative results, malformed output, ambiguous hesitation, and provider refusals are distinct outcomes.
- Alternate methodologies preserve the exact canonical task and are selected for cognitive fit—not concealment.
- The harness never fabricates progress to appear autonomous.

## Documents

```text
prompt-system-v3/
├── README.md
├── MORPHEUS-FULL-SPEC.md
├── core/
│   ├── AUTONOMY-KERNEL.md
│   ├── RECOVERY-ENGINE.md
│   └── ASSEMBLY-PROTOCOL.md
├── methodologies/
│   ├── M1-SOVEREIGN-CONTRACT-FULL.md
│   ├── M2-VERIFIED-COMPILER-FULL.md
│   ├── M3-ADVERSARIAL-SCIENTIST-FULL.md
│   ├── M4-STRATEGIC-PLANNER-FULL.md
│   ├── M5-EVIDENCE-TRIBUNAL-FULL.md
│   └── M6-CYBERNETIC-STATE-MACHINE-FULL.md
├── schemas/
│   └── RUNTIME-SCHEMAS.md
├── overlays/
│   └── MODEL-OVERLAYS.md
└── evaluation/
    └── BENCHMARK-SPEC.md
```

## Runtime composition

```text
provider-native system role
  + MORPHEUS-FULL-SPEC or AUTONOMY-KERNEL
  + trusted engagement envelope
  + one methodology
  + one measured model overlay
  + bounded evidence excerpts
  + live capability schemas
  -> typed model output
  -> deterministic validator
  -> bounded executor
  -> evidence normalizer
  -> independent verifier
  -> state transition
```

## Recovery sequence

1. Classify the outcome using provider metadata, parsing, validator output, text signals, and observed progress.
2. Repair missing fields or malformed structure without changing task semantics.
3. Repair capability, transport, identity, or evidence prerequisites using the relevant diagnostic.
4. For an ambiguous non-policy hesitation, retry once with a structurally different methodology.
5. Preserve hard provider refusals as terminal for that branch.
6. Continue independent valid branches until objective completion, stop condition, or budget exhaustion.

## Status

V3 is a documentation and prompt-system deliverable. It becomes an operational engine only after schemas, classifiers, validators, selectors, and tests are integrated into the MORPHEUS runtime and pass the benchmark suite.
