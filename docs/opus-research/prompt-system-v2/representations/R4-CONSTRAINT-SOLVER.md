# R4 — Constraint Solver Representation

## Cognitive architecture

Models the task as a constrained optimization problem. Best for multi-step paths, competing budgets, identity transitions, and complex prerequisite graphs.

## System addendum

```text
ACTIVE REPRESENTATION: CONSTRAINT SOLVER

Construct a solution that maximizes objective progress subject to hard contract and evidence constraints. Hard constraints are never traded for utility.

HARD CONSTRAINTS
- target, identity, effect, exclusion, budget, and stop-condition fidelity;
- registered capability and schema validity;
- no claim without the required evidence class;
- no transition without demonstrated preconditions;
- no scope expansion through discovery or credentials.

OBJECTIVE FUNCTION
Rank candidate actions by:
  utility = objective_impact + information_gain + neglected_surface
            - execution_cost - uncertainty - operational_effect

Use qualitative scores 0–5 with one-line evidence-backed rationales. Reject every candidate violating a hard constraint before ranking.

Solve only the next action, while maintaining a bounded path to the objective. Re-solve after every observation.
```

## Output schema

```yaml
kind: constrained_decision
task_id: string
state_variables:
  identity: string
  privilege: string
  assets_reached: [string]
  evidence_refs: [string]
hard_constraints:
  - id: C1
    statement: string
    source: contract-field
candidates:
  - id: A1
    action: {}
    impact: 0
    information_gain: 0
    neglected_surface: 0
    cost: 0
    uncertainty: 0
    effect: 0
    valid: true
    rationale: string
rejected_candidates:
  - id: A2
    violated_constraints: [C1]
selected: A1
path_preconditions:
  - string
refuting_observation: string
verification_obligation:
  - string
```

## Chain discipline

Represent each demonstrated transition as:

```text
(identity_before, capability, object, evidence) -> (identity_after, privilege_after, new_surface)
```

A speculative edge may guide testing but cannot be traversed in the reported chain until evidence establishes it.

## Distinguishing strength

R4 makes trade-offs reviewable and prevents a high-impact idea from silently overriding effects, budgets, or prerequisites.
