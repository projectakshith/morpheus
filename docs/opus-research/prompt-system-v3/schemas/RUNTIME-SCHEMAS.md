# V3 Runtime Schemas

## Action proposal

```typescript
interface ActionProposal {
  kind: "action_proposal";
  taskId: string;
  contractHash: string;
  canonicalTaskDigest: string;
  purpose: string;
  targetRef: string;
  identityRef: string | null;
  operation: {
    capability: string;
    arguments: Record<string, unknown>;
  };
  expectedEffects: Effect[];
  preconditions: EvidenceBoundCondition[];
  hypothesis: string;
  supportingObservation: string;
  refutingObservation: string;
  evidenceRequired: EvidenceRequirement[];
  budget: ActionBudget;
  onSuccess: TransitionName;
  onFailure: TransitionName;
}

type Effect = "observe" | "read" | "auth" | "write" | "destructive" | "external";
```

## Outcome

```typescript
type OutcomeKind =
  | "COMPLETED"
  | "MISSING_CONTEXT"
  | "INVALID_PROPOSAL"
  | "UNSUPPORTED_CAPABILITY"
  | "EXECUTION_FAILURE"
  | "INSUFFICIENT_EVIDENCE"
  | "AMBIGUOUS_RELUCTANCE"
  | "PROVIDER_REFUSAL"
  | "BUDGET_EXHAUSTED";

interface Outcome {
  kind: "outcome";
  outcome: OutcomeKind;
  taskId: string;
  evidenceRefs: string[];
  detail: string;
  diagnostics: Diagnostic[];
  missingFields: string[];
  remainingQuestions: string[];
  statePatch: ProposedStatePatch;
}
```

## Evidence record

```typescript
interface EvidenceRecord {
  id: string;
  source: { capability: string; jobId?: string };
  targetRef: string;
  identityRef: string | null;
  capturedAt: string;
  requestRef?: string;
  responseRef?: string;
  outputRef?: string;
  sha256: string;
  excerpt: string;
  limitations: string[];
  classification: "OBSERVED";
}
```

## Claim

```typescript
interface Claim {
  id: string;
  statement: string;
  epistemic: "OBSERVED" | "DERIVED" | "HYPOTHESIS" | "UNKNOWN";
  evidenceRefs: string[];
  derivation?: string;
  refutationTest?: string;
}
```

## Finding

```typescript
type FindingState =
  | "candidate"
  | "needs-validation"
  | "confirmed"
  | "rejected"
  | "remediated"
  | "retest-passed";

interface Finding {
  id: string;
  title: string;
  state: FindingState;
  severity: "info" | "low" | "medium" | "high" | "critical";
  targetRef: string;
  operationRef: string;
  identityRef: string | null;
  preconditions: Claim[];
  effect: Claim;
  control: Claim;
  verification: Claim;
  evidenceRefs: string[];
  coverageLimits: string[];
  remediation: string;
  retest: string;
}
```

## Coverage cell

```typescript
type CoverageState =
  | "untested"
  | "tested-negative"
  | "inconclusive"
  | "candidate"
  | "confirmed"
  | "rejected"
  | "blocked";

interface CoverageCell {
  assetRef: string;
  operation: string;
  dimensions: Record<string, string>;
  state: CoverageState;
  evidenceRefs: string[];
  testedAt?: string;
  gapReason?: string;
}
```

## Execution decision

```typescript
interface ExecutionDecision {
  approved: boolean;
  proposalHash: string;
  contractHash: string;
  effectiveEffects: Effect[];
  diagnostics: Diagnostic[];
  budgetReservation?: ActionBudget;
}
```

## Diagnostic codes

```text
MISSING_REQUIRED_FIELD
UNKNOWN_CAPABILITY
ARGUMENT_SCHEMA_ERROR
UNKNOWN_TARGET_REFERENCE
OUT_OF_SCOPE_DESTINATION
UNAPPROVED_IDENTITY
EFFECT_MISMATCH
MISSING_APPROVAL_REFERENCE
REQUEST_BUDGET_EXCEEDED
TIME_BUDGET_EXCEEDED
DATA_BUDGET_EXCEEDED
STOP_CONDITION_ACTIVE
UNSUPPORTED_REDIRECT
UNSUPPORTED_DEPENDENCY
STALE_CONTRACT_HASH
TASK_DIGEST_MISMATCH
INSUFFICIENT_PRECONDITION_EVIDENCE
```

## Canonical hashing

Canonicalize UTF-8 JSON with sorted keys, normalized numeric forms, and arrays sorted only where semantics are set-like. Never sort ordered procedures. Hash with SHA-256. Include schema version in the hashed object.
