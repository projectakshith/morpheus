import type { ToolDefinition } from "../core/types";
import type { StageId } from "../security/campaign/types";

/**
 * `request_stage_tools`: the single, operator-controlled hatch out of stage
 * tool gating. It never unlocks silently and never auto-approves — the request
 * goes to the operator as an approval, is recorded in the campaign log, and
 * only an explicit allow adds the tools to this run's granted set.
 */

export interface StageToolApprovalRequest {
  tools: string[];
  reason: string;
  stage: StageId;
}

export interface RequestStageToolsOptions {
  /** Active roadmap stage at call time. */
  stage: () => StageId;
  /** Ask the operator; only "allow" grants anything. */
  approve: (request: StageToolApprovalRequest) => Promise<"allow" | "deny">;
  /** Called with the approved tool names. */
  grant: (tools: string[]) => void;
  /** Whether a tool name exists in the attack-mode catalogue. */
  exists?: (tool: string) => boolean;
}

export const MAX_REQUESTED_STAGE_TOOLS = 8;

export function createRequestStageToolsTool(options: RequestStageToolsOptions): ToolDefinition {
  return {
    name: "request_stage_tools",
    description:
      "Ask the operator to unlock specific attack tools that belong to another roadmap stage for the rest of this run. Use only when the current stage's tools cannot answer the leading question and the best alternative would test a weaker hypothesis or block the stage gate. Provide tool names and the concrete reason. Returns granted or denied; a denied request must not be retried with the same tools.",
    parameters: {
      type: "object",
      properties: {
        tools: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: MAX_REQUESTED_STAGE_TOOLS,
          description: "Exact tool names to unlock for this run.",
        },
        reason: {
          type: "string",
          description: "Why the current stage's tools are insufficient.",
        },
      },
      required: ["tools", "reason"],
    },
    execute: async (args) => {
      const tools = Array.isArray(args.tools)
        ? [...new Set(args.tools.map((name) => String(name ?? "").trim()).filter(Boolean))].slice(0, MAX_REQUESTED_STAGE_TOOLS)
        : [];
      const reason = String(args.reason ?? "").trim().slice(0, 500);
      if (tools.length === 0) return "Error: tools must be a non-empty list of tool names.";
      if (!reason) return "Error: reason is required so the operator can decide.";
      if (options.exists) {
        const unknown = tools.filter((name) => !options.exists!(name));
        if (unknown.length > 0) {
          return `Error: unknown tool(s): ${unknown.join(", ")}. Use an exact name from the available tools.`;
        }
      }
      const stage = options.stage();
      const decision = await options.approve({ tools, reason, stage });
      if (decision !== "allow") {
        return `Denied by operator. Tools not granted: ${tools.join(", ")}. Continue with the current stage's tools, or record why with security_state raise_blocker.`;
      }
      options.grant(tools);
      return `Granted for this run: ${tools.join(", ")}. They are now available alongside the current stage's tools.`;
    },
  };
}
