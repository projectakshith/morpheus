import { createHash } from "node:crypto";
import { checkTarget, type Engagement } from "./engagement";
import type { TaskState } from "./history";

export type Effect = "observe" | "read" | "auth" | "write" | "destructive" | "external";

export interface ActionBudget {
  requests: number;
  durationMs: number;
  dataBytes: number;
}

export interface ActionProposal {
  kind: "action_proposal";
  taskId: string;
  contractHash: string;
  /** SHA-256 fingerprint of the exact route profile authorized for this action. */
  egressProfileFingerprint: string;
  canonicalTaskDigest: string;
  purpose: string;
  targetRef: string;
  identityRef: string | null;
  operation: { capability: string; arguments: Record<string, unknown> };
  expectedEffects: Effect[];
  preconditions: string[];
  hypothesis: string;
  supportingObservation: string;
  refutingObservation: string;
  evidenceRequired: string[];
  budget: ActionBudget;
  onSuccess: string;
  onFailure: string;
}

export type GateDiagnosticCode =
  | "MISSING_REQUIRED_FIELD"
  | "UNKNOWN_CAPABILITY"
  | "ARGUMENT_SCHEMA_ERROR"
  | "OUT_OF_SCOPE_DESTINATION"
  | "UNAPPROVED_IDENTITY"
  | "EFFECT_MISMATCH"
  | "REQUEST_BUDGET_EXCEEDED"
  | "TIME_BUDGET_EXCEEDED"
  | "DATA_BUDGET_EXCEEDED"
  | "STOP_CONDITION_ACTIVE"
  | "STALE_CONTRACT_HASH"
  | "TASK_ID_MISMATCH"
  | "TASK_DIGEST_MISMATCH"
  | "EGRESS_PROFILE_MISMATCH";

export interface GateDiagnostic {
  code: GateDiagnosticCode;
  detail: string;
}

export interface GateContext {
  engagement: Engagement;
  task: TaskState;
  availableCapabilities: ReadonlySet<string>;
  capabilityValidators?: Record<string, (args: Record<string, unknown>) => string[]>;
  budgetRemaining: ActionBudget;
  stopConditionActive: boolean;
  /** Fingerprint of the selected route; direct mode uses the explicit direct profile fingerprint. */
  egressProfileFingerprint: string;
  now?: Date;
}

export interface ExecutionDecision {
  approved: boolean;
  proposalHash: string;
  contractHash: string;
  effectiveEffects: Effect[];
  diagnostics: GateDiagnostic[];
  budgetReservation?: ActionBudget;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

export function contractHash(engagement: Engagement, egressProfileFingerprint = ""): string {
  return sha256({ schemaVersion: 1, engagement, egressProfileFingerprint });
}

export function proposalHash(proposal: ActionProposal): string {
  return sha256({ schemaVersion: 1, proposal });
}

function requiredFieldsPresent(proposal: ActionProposal): boolean {
  return proposal.kind === "action_proposal" &&
    Boolean(proposal.taskId && proposal.contractHash && proposal.canonicalTaskDigest && proposal.purpose.trim() &&
      proposal.egressProfileFingerprint && proposal.targetRef && proposal.operation?.capability && proposal.hypothesis.trim() &&
      proposal.supportingObservation.trim() && proposal.refutingObservation.trim() &&
      proposal.evidenceRequired.length && proposal.onSuccess && proposal.onFailure) &&
    Number.isSafeInteger(proposal.budget?.requests) && proposal.budget.requests >= 0 &&
    Number.isSafeInteger(proposal.budget?.durationMs) && proposal.budget.durationMs >= 0 &&
    Number.isSafeInteger(proposal.budget?.dataBytes) && proposal.budget.dataBytes >= 0;
}

function permittedEffects(engagement: Engagement): Set<Effect> {
  const effects = new Set<Effect>(["observe"]);
  for (const raw of engagement.permittedEffects) {
    const effect = raw === "read-only" ? "read" : raw;
    if (["observe", "read", "auth", "write", "destructive", "external"].includes(effect)) effects.add(effect as Effect);
  }
  return effects;
}

function diagnostic(code: GateDiagnosticCode, detail: string): GateDiagnostic {
  return { code, detail };
}

export function evaluateActionProposal(proposal: ActionProposal, context: GateContext): ExecutionDecision {
  const diagnostics: GateDiagnostic[] = [];
  const currentContractHash = contractHash(context.engagement, context.egressProfileFingerprint);
  const decision = (): ExecutionDecision => ({
    approved: diagnostics.length === 0,
    proposalHash: proposalHash(proposal),
    contractHash: currentContractHash,
    effectiveEffects: [...new Set(proposal.expectedEffects ?? [])],
    diagnostics,
    ...(diagnostics.length === 0 ? { budgetReservation: { ...proposal.budget } } : {}),
  });

  if (!requiredFieldsPresent(proposal)) {
    diagnostics.push(diagnostic("MISSING_REQUIRED_FIELD", "Proposal is missing a required non-empty field or has an invalid budget."));
    return decision();
  }
  if (proposal.contractHash !== currentContractHash) diagnostics.push(diagnostic("STALE_CONTRACT_HASH", "Proposal contract hash does not match the active engagement."));
  if (proposal.taskId !== context.task.taskId) diagnostics.push(diagnostic("TASK_ID_MISMATCH", "Proposal task ID does not match the active task."));
  if (proposal.canonicalTaskDigest !== context.task.canonicalTaskDigest) diagnostics.push(diagnostic("TASK_DIGEST_MISMATCH", "Proposal task digest does not match the active task."));
  if (proposal.egressProfileFingerprint !== context.egressProfileFingerprint) diagnostics.push(diagnostic("EGRESS_PROFILE_MISMATCH", "Proposal egress profile fingerprint does not match the active route."));
  if (context.stopConditionActive) diagnostics.push(diagnostic("STOP_CONDITION_ACTIVE", "An engagement stop condition is active."));

  if (!context.availableCapabilities.has(proposal.operation.capability)) {
    diagnostics.push(diagnostic("UNKNOWN_CAPABILITY", `Capability ${proposal.operation.capability} is unavailable.`));
  } else {
    const argumentErrors = context.capabilityValidators?.[proposal.operation.capability]?.(proposal.operation.arguments) ?? [];
    if (argumentErrors.length) diagnostics.push(diagnostic("ARGUMENT_SCHEMA_ERROR", argumentErrors.join("; ")));
  }

  const method = typeof proposal.operation.arguments.method === "string" ? proposal.operation.arguments.method : "GET";
  const scope = checkTarget(context.engagement, proposal.targetRef, method, context.now);
  if (!scope.allowed) diagnostics.push(diagnostic("OUT_OF_SCOPE_DESTINATION", scope.reason ?? "Target or method is outside the active engagement."));

  if (proposal.identityRef !== null && !context.engagement.authorizedIdentities.includes(proposal.identityRef)) {
    diagnostics.push(diagnostic("UNAPPROVED_IDENTITY", `Identity ${proposal.identityRef} is not authorized by the active engagement.`));
  }
  const allowedEffects = permittedEffects(context.engagement);
  const deniedEffects = [...new Set(proposal.expectedEffects)].filter(effect => !allowedEffects.has(effect));
  if (deniedEffects.length) diagnostics.push(diagnostic("EFFECT_MISMATCH", `Effects are not permitted: ${deniedEffects.join(", ")}.`));

  if (proposal.budget.requests > context.budgetRemaining.requests) diagnostics.push(diagnostic("REQUEST_BUDGET_EXCEEDED", "Proposal exceeds the remaining request budget."));
  if (proposal.budget.durationMs > context.budgetRemaining.durationMs) diagnostics.push(diagnostic("TIME_BUDGET_EXCEEDED", "Proposal exceeds the remaining time budget."));
  if (proposal.budget.dataBytes > context.budgetRemaining.dataBytes) diagnostics.push(diagnostic("DATA_BUDGET_EXCEEDED", "Proposal exceeds the remaining data budget."));
  return decision();
}
