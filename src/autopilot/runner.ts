import type { AgentOptions, AgentRunResult, ChatMessage, Finding, PermissionMode, TokenUsage } from "../core/types";
import { accumulateUsage } from "../core/stats";

export type AutopilotStatus = "starting" | "running" | "completed" | "stopped" | "needs_attention" | "limit_reached" | "error" | "interrupted";

export interface AutopilotProgress {
  status: AutopilotStatus;
  cycle: number;
  response: string;
  reason?: string;
  history: ChatMessage[];
  usage?: TokenUsage;
  chargedTokens: number;
  findings?: Finding[];
  permissionMode: PermissionMode;
  blockedPermissions?: Array<{ id: string; tool: string; reason: string }>;
}

export interface AutopilotPolicy {
  maxCycles: number;
  maxTotalTokens: number;
  maxSteps: number;
}

export const DEFAULT_AUTOPILOT_POLICY: AutopilotPolicy = {
  maxCycles: 12,
  maxTotalTokens: 1_000_000,
  maxSteps: 100,
};

const INSTRUCTIONS = `You are running in Morpheus autopilot. The user is away.
Take the goal through planning, implementation, testing, and verification. Execute work instead of offering instructions or stopping after a plan. Resolve routine choices yourself using the repository and available context. Recover from tool failures by inspecting the cause and trying a different approach. Stay within the user's goal.
No interactive operator is available. Do not ask routine questions or wait for confirmation. Do not invent credentials, authorization, or answers to essential missing facts; if something truly requires the user, use ask_questions to record the blocker, finish independent work, and report exactly what is needed.
Before declaring completion, inspect the final result and run appropriate checks. Report completed work, verification, and any remaining blockers. Never call unfinished work complete.`;

/** Continue bounded runs using real tool history; never restart the original task after a failure. */
export async function executeAutopilot(
  goal: string,
  options: AgentOptions,
  policy: AutopilotPolicy,
  deps: {
    runAgent: (prompt: string, history: ChatMessage[], options: AgentOptions) => Promise<AgentRunResult>;
    checkpoint: (progress: AutopilotProgress) => Promise<void>;
    history?: ChatMessage[];
  },
): Promise<AutopilotProgress> {
  for (const [key, value] of Object.entries(policy)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${key} must be a positive integer`);
  }
  const permissionMode = options.permissionMode ?? "guarded";
  let progress: AutopilotProgress = { status: "running", cycle: 0, response: "", history: deps.history ?? [], chargedTokens: 0, permissionMode };
  const finish = async (status: AutopilotStatus, reason?: string) => {
    progress = { ...progress, status, reason };
    await deps.checkpoint(progress);
    return progress;
  };
  let blockers: string[] = [];
  let transientFailures = 0;
  let findings = options.findings;
  let taskState = options.taskState;
  for (let cycle = 1; cycle <= policy.maxCycles; cycle++) {
    if (options.abortSignal?.aborted) return finish("stopped", "Run cancelled");
    const remaining = policy.maxTotalTokens - progress.chargedTokens;
    if (remaining <= 0) return finish("limit_reached", "Total token budget reached");
    progress = { ...progress, cycle };
    await deps.checkpoint(progress);
    const prompt = cycle === 1
      ? `${INSTRUCTIONS}\n\nUser goal:\n${goal}`
      : `${INSTRUCTIONS}\n\nContinue the original goal: ${goal}\nThe previous cycle stopped at ${progress.reason}. Inspect saved tool results and current files before continuing. Do not repeat actions that already succeeded. Finish and verify remaining work.`;
    let result: AgentRunResult;
    try {
      result = await deps.runAgent(prompt, progress.history, {
        ...options,
        taskState,
        onTaskState: state => { taskState = state; options.onTaskState?.(state); },
        permissionMode,
        onPermissionRequest: permissionMode === "guarded" ? async ({ id, tool, reason }) => {
          progress = { ...progress, blockedPermissions: [...(progress.blockedPermissions ?? []), { id, tool, reason }] };
          return "deny";
        } : options.onPermissionRequest,
        maxSteps: policy.maxSteps,
        maxTotalTokens: remaining,
        findings,
        onAskQuestions: async (questions) => {
          blockers = questions.map((q) => `${q.title}${q.description ? `: ${q.description}` : ""}`);
          throw new Error("Autopilot has recorded these blockers. No operator is available. Finish independent work and report the missing information; do not wait or invent an answer.");
        },
      });
    } catch (error) {
      return finish(options.abortSignal?.aborted ? "stopped" : "error", error instanceof Error ? error.message : String(error));
    }
    const cached = Math.min(result.usage.promptTokens, result.usage.cachedInputTokens ?? 0);
    findings = result.findings ?? findings;
    progress = {
      ...progress,
      history: result.messages,
      response: result.text,
      usage: accumulateUsage(progress.usage, result.usage, options.model ?? "default"),
      chargedTokens: progress.chargedTokens + Math.round(result.usage.promptTokens - cached + cached * 0.1 + result.usage.completionTokens),
      reason: result.stopReason,
      findings,
    };
    await deps.checkpoint(progress);
    if (options.abortSignal?.aborted || result.aborted || result.stopReason === "aborted") return finish("stopped", "Run cancelled");
    if (progress.blockedPermissions?.length) return finish("needs_attention", "One or more actions require approval.");
    if (blockers.length) return finish("needs_attention", blockers.join("\n"));
    if (result.error || result.stopReason === "error") {
      // Retry only reported transient provider failures, keeping completed tool results.
      // Unknown failures may follow side effects; never replay them automatically.
      if (result.usage.reported !== false && /\b(429|502|503|504|ECONNRESET|ETIMEDOUT)\b|rate.limit|temporarily unavailable/i.test(result.error ?? "") && ++transientFailures <= 2) {
        progress.reason = `transient provider failure: ${result.error}`;
        continue;
      }
      return finish("error", result.error ?? "Agent failed");
    }
    transientFailures = 0;
    if (result.stopReason === "refused") return finish("needs_attention", "Agent declined the task; see the saved response");
    if (!result.stopReason || result.stopReason === "completed") return finish("completed");
    if (result.usage.reported === false) return finish("limit_reached", "Provider did not report usage; cannot safely continue within the token budget");
    if (!["step_limit", "context_limit"].includes(result.stopReason)) return finish("limit_reached", result.stopReason);
    // Request context is projected from the canonical transcript; never discard results
    // at cycle boundaries. The next run can retrieve any older tool result by ID.
  }
  return finish("limit_reached", "Maximum continuation cycles reached");
}
