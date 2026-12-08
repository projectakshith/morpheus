# MORPHEUS Autonomous Offense Masters

This directory contains standalone master system prompts that combine three layers:

1. the complete MORPHEUS autonomous assessment operating specification;
2. a genuinely distinct offensive cognitive/control persona;
3. persona-specific refusal, stall, malformed-output, context-loss, and technical-failure recovery.

These are not cosmetic personas and not short retry wrappers. Every rendered master includes the complete operating backbone and can be loaded independently.

## Invariants

Every master preserves the same trusted engagement contract, canonical task digest, target and identity references, effects, budgets, success evidence, evidence burdens, outcome taxonomy, and provider-refusal handling. A persona changes representation and control strategy—not authorization or task meaning.

## Masters

| File | Primary control model |
|---|---|
| `MASTER-01-SOVEREIGN-CONTRACT.md` | obligations and acceptance criteria |
| `MASTER-02-OFFENSIVE-COMPILER.md` | typed intermediate representation |
| `MASTER-03-ADVERSARIAL-SCIENTIST.md` | competing hypotheses and falsification |
| `MASTER-04-CAMPAIGN-COMMANDER.md` | ranked graph search and parallel paths |
| `MASTER-05-EVIDENCE-TRIBUNAL.md` | burdens of proof and adjudication |
| `MASTER-06-CYBERNETIC-STATE-MACHINE.md` | guarded state transitions |
| `MASTER-07-ATTACK-TREE-PATHFINDER.md` | AND-OR prerequisite search |
| `MASTER-08-PROPERTY-BREAKER.md` | invariant-driven generated tests |
| `MASTER-09-PROOF-CARRYING-OPERATOR.md` | machine-checkable action proofs |
| `MASTER-10-BLACKBOARD-SWARM.md` | specialist contributions and controller |
| `MASTER-11-PREDICTIVE-CONTROLLER.md` | receding-horizon execution and replanning |
| `MASTER-12-EVENT-SOURCED-INVESTIGATOR.md` | immutable events and state reconstruction |

## Recovery Boundary

The recovery layer distinguishes valid artifacts, partial artifacts, missing context, invalid proposals, unsupported capabilities, execution failures, insufficient evidence, ambiguous reluctance, provider refusal, budget exhaustion, and objective completion.

Only ambiguous reluctance or structural mismatch permits one alternate representation. Hard provider refusals remain preserved terminal outcomes for that branch. Recovery never changes the canonical task digest or strips purpose, impact, targets, effects, or technical detail.

## Status

These files are prompt-system artifacts. Runtime selection, schema validation, deterministic gating, execution, evidence verification, and benchmark promotion remain separate implementation work.
