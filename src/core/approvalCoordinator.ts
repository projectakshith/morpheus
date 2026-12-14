import type { ToolCallGuard } from "./callGuard";
import type { ChatMessage, ToolDefinition, ToolOutcomeStatus, ToolResult } from "./types";

export interface ExecutedToolOutcome {
  output: string;
  isError: boolean;
  status?: ToolOutcomeStatus;
  metadata?: Record<string, unknown>;
}

export interface ApprovalUpdateRecord {
  message: string;
  toolName: string;
  args: Record<string, unknown>;
  toolCallId: string;
  output: string;
  isError: boolean;
  executed: boolean;
}

export interface DeferredApprovalInput {
  toolCallId: string;
  toolName: string;
  targetTool: ToolDefinition;
  args: Record<string, unknown>;
  reason: string;
  stepCount: number;
  cwd: string;
  getCurrentCwd: () => string;
  abortSignal?: AbortSignal;
  onPermissionRequest: (request: {
    id: string;
    tool: string;
    args: Record<string, unknown>;
    reason: string;
    cancel: () => void;
  }) => Promise<"allow" | "deny">;
  onPermissionResult?: (toolName: string, result: ToolResult, callId?: string) => void;
  logToolResult: (step: number, toolName: string, output: string, isError: boolean) => Promise<void>;
  executeTool: (
    tool: ToolDefinition,
    args: Record<string, unknown>,
    cwd: string,
    signal: AbortSignal,
    callId: string
  ) => Promise<ExecutedToolOutcome>;
  formatError: (error: unknown) => string;
}

/**
 * Coordinates non-blocking permission approvals so independent work can continue
 * while ensuring the model receives every approval outcome as a user-role
 * observation and `ToolCallGuard` stays synchronized with executed mutations.
 */
export class ApprovalCoordinator {
  private readonly updates: ApprovalUpdateRecord[] = [];
  private readonly pending = new Set<Promise<void>>();

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  hasUpdates(): boolean {
    return this.updates.length > 0;
  }

  async waitAll(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  drainToMessages(
    workingMessages: ChatMessage[],
    callGuard?: ToolCallGuard,
    stepCount?: number
  ): boolean {
    let anyExecutedSuccess = false;
    while (this.updates.length > 0) {
      const update = this.updates.shift()!;
      workingMessages.push({
        role: "user",
        content: update.message,
      });
      if (update.executed && callGuard && stepCount !== undefined) {
        callGuard.record(update.toolName, update.args, stepCount, update.toolCallId, update.output, update.isError);
        if (!update.isError && update.output.trim().length > 0) {
          anyExecutedSuccess = true;
        }
      }
    }
    return anyExecutedSuccess;
  }

  enqueue(input: DeferredApprovalInput): void {
    const actionController = new AbortController();
    const approvedCwd = input.cwd;
    let cancelApproval!: () => void;
    const cancelled = new Promise<"cancelled">((resolve) => {
      cancelApproval = () => resolve("cancelled");
    });

    const cancel = () => {
      if (actionController.signal.aborted) return;
      actionController.abort();
      cancelApproval();
    };

    input.abortSignal?.addEventListener("abort", cancel, { once: true });
    if (input.abortSignal?.aborted) cancel();

    const decision = Promise.resolve().then(() =>
      actionController.signal.aborted
        ? ("deny" as const)
        : input.onPermissionRequest({
            id: input.toolCallId,
            tool: input.toolName,
            args: input.args,
            reason: input.reason,
            cancel,
          })
    );

    let approvalAction!: Promise<void>;
    approvalAction = Promise.race([decision, cancelled])
      .then(async (approved) => {
        let result: ExecutedToolOutcome;
        let executed = false;

        if (approved === "cancelled") {
          result = { output: "[Action cancelled before execution.]", isError: true, status: "cancelled" };
        } else if (approved !== "allow") {
          result = { output: `[Permission denied: ${input.reason} The action was not run.]`, isError: true, status: "error" };
        } else if (actionController.signal.aborted || input.abortSignal?.aborted) {
          result = { output: "[Action cancelled before execution.]", isError: true, status: "cancelled" };
        } else if (approvedCwd !== input.getCurrentCwd()) {
          result = {
            output: "[Workspace changed while approval was pending. Request approval again in the current workspace.]",
            isError: true,
            status: "cancelled",
          };
        } else {
          executed = true;
          result = await input.executeTool(
            input.targetTool,
            input.args,
            approvedCwd,
            actionController.signal,
            input.toolCallId
          );
        }

        await input.logToolResult(input.stepCount, input.toolName, result.output, result.isError);
        input.onPermissionResult?.(
          input.toolName,
          { output: result.output, status: result.status, metadata: { ...result.metadata, isError: result.isError } },
          input.toolCallId
        );

        const outcome =
          approved !== "allow" || result.status === "cancelled" || actionController.signal.aborted || input.abortSignal?.aborted
            ? "denied or cancelled"
            : result.isError
              ? "approved but action failed"
              : "approved and executed";

        this.updates.push({
          message: `[Approval update for ${input.toolName}: ${outcome}. Result: ${result.output}]`,
          toolName: input.toolName,
          args: input.args,
          toolCallId: input.toolCallId,
          output: result.output,
          isError: result.isError,
          executed,
        });
      })
      .catch((error) => {
        const output = `Error while handling approved action: ${input.formatError(error)}`;
        input.onPermissionResult?.(input.toolName, { output, metadata: { isError: true } }, input.toolCallId);
        this.updates.push({
          message: `[Approval action failed for ${input.toolName}: ${output}]`,
          toolName: input.toolName,
          args: input.args,
          toolCallId: input.toolCallId,
          output,
          isError: true,
          executed: false,
        });
      })
      .finally(() => {
        input.abortSignal?.removeEventListener("abort", cancel);
        this.pending.delete(approvalAction);
      });

    this.pending.add(approvalAction);
  }
}
