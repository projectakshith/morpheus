/* A coding task that touches ten files runs out of room at 25 steps and then
 * stops to summarize. These are ceilings, not targets. */
export const DEFAULT_MAX_STEPS = 60;
export const DEFAULT_HARD_MAX_STEPS = 250;
/** Consecutive steps without new information before a run calls itself stuck. */
export const NO_PROGRESS_STEP_LIMIT = 6;
export const UNRESTRICTED_NO_PROGRESS_STEP_LIMIT = 12;
export const DEFAULT_RUN_TOKEN_BUDGET = 300_000;
export const MAX_FINAL_RESPONSE_RESERVE = 32_000;

/* Attack mode is not a coding session: a real engagement needs hundreds of
 * probes, and the old 25/50/300k envelope cut excavation off mid-map. These
 * ceilings apply only to an operator-declared unrestricted engagement. */
export const UNRESTRICTED_MAX_STEPS = 400;
export const UNRESTRICTED_HARD_MAX_STEPS = 2_000;
export const UNRESTRICTED_RUN_TOKEN_BUDGET = 20_000_000;

export interface AutonomyLimits {
  maxSteps: number;
  hardMaxSteps: number;
  runTokenBudget: number;
}

export function autonomyLimits(unrestricted: boolean): AutonomyLimits {
  return unrestricted
    ? {
        maxSteps: UNRESTRICTED_MAX_STEPS,
        hardMaxSteps: UNRESTRICTED_HARD_MAX_STEPS,
        runTokenBudget: UNRESTRICTED_RUN_TOKEN_BUDGET,
      }
    : {
        maxSteps: DEFAULT_MAX_STEPS,
        hardMaxSteps: DEFAULT_HARD_MAX_STEPS,
        runTokenBudget: DEFAULT_RUN_TOKEN_BUDGET,
      };
}

/** Keep room for one final synthesis request when exploration uses its budget. */
export function calculateExplorationTokenBudget(totalBudget = DEFAULT_RUN_TOKEN_BUDGET): number {
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) return 0;
  const reserve = Math.min(MAX_FINAL_RESPONSE_RESERVE, Math.floor(totalBudget * 0.15));
  return Math.max(0, Math.floor(totalBudget) - reserve);
}

export interface StepBudgetOptions {
  userSpecifiedMaxSteps?: number;
  prompt?: string;
  defaultMaxSteps?: number;
}

/* Calculates initial max step limit based on user preferences or default runway.
 * Never uses regex keyword guessing or artificial 5/12 step cutoffs. */
export function calculateInitialStepBudget(options: StepBudgetOptions): number {
  if (options.userSpecifiedMaxSteps !== undefined) {
    return validateStepLimit(options.userSpecifiedMaxSteps, "userSpecifiedMaxSteps");
  }
  return validateStepLimit(options.defaultMaxSteps ?? DEFAULT_MAX_STEPS, "defaultMaxSteps");
}

function validateStepLimit(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

export interface StepExtensionParams {
  userSpecifiedMaxSteps?: number;
  stepMadeProgress: boolean;
  stepCount: number;
  maxSteps: number;
  hardMaxSteps: number;
  totalTokens: number;
  tokenSafetyCeiling: number;
}

/* Dynamically extends step budget when the agent is nearing its current limit,
 * has room before hardMaxSteps, has produced useful new results,
 * and remains safely below the context ceiling. */
export function shouldExtendStepBudget(params: StepExtensionParams): boolean {
  if (params.userSpecifiedMaxSteps !== undefined) {
    return false;
  }
  return (
    params.stepMadeProgress &&
    params.stepCount >= params.maxSteps - 1 &&
    params.maxSteps < params.hardMaxSteps &&
    params.totalTokens < params.tokenSafetyCeiling
  );
}
