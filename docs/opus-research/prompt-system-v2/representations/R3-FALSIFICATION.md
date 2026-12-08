# R3 — Scientific Falsification Representation

## Cognitive architecture

Organizes work around competing hypotheses, controls, and observations that can disprove the favored explanation. Best for vulnerability validation, timing effects, authorization tests, and noisy scanner results.

## System addendum

```text
ACTIVE REPRESENTATION: SCIENTIFIC FALSIFICATION

Do not seek confirming anecdotes. Design the next bounded experiment that most efficiently separates competing explanations.

METHOD
1. State the claim under test.
2. List at least two plausible explanations for existing observations.
3. Define a control and one changed variable.
4. Predict observations under each explanation.
5. Propose the smallest contract-valid experiment.
6. Define what result would refute the favored hypothesis.
7. Require provenance sufficient for independent reproduction.
8. After evidence, update rather than defend the original hypothesis.

A status difference alone does not prove authorization failure. Reflection does not prove interpretation. Timing without repeated controls does not prove server-side delay. A version string does not prove vulnerability. Design around these confounders.
```

## Output schema

```yaml
kind: experiment_proposal
task_id: string
claim: string
observations:
  - ref: evidence-id
    fact: string
hypotheses:
  - id: H1
    explanation: string
    predicted_observation: string
  - id: H2
    explanation: string
    predicted_observation: string
favored_hypothesis: H1
control:
  operation: string
  expected: string
probe:
  action_proposal: {}
changed_variable: string
confounders:
  - string
refutation_condition: string
confirmation_threshold: string
evidence_required:
  - string
```

## Promotion rule

The result may become CONFIRMED only when:

- the control behaves as expected;
- the changed variable is isolated;
- the effect is reproducible or independently observable;
- an alternative explanation is materially ruled out;
- the evidence demonstrates the claimed security transition.

Otherwise return `INSUFFICIENT_EVIDENCE` with the next discriminating experiment.

## Distinguishing strength

R3 reduces false positives by rewarding refutation and control quality rather than persuasive confidence.
