import { STAGES, stageAllowsTool, stageDef } from "./stages";
import type { StageId } from "./types";

/**
 * Stage tool gate.
 *
 * The attack-mode tool surface is scoped to the active roadmap stage so the
 * model is offered the few tools that answer the current question, and cannot
 * "validate before enumerating" by simply reaching for a later stage's tool.
 * One operator-controlled hatch exists (`request_stage_tools`): tools the
 * operator approves are added to the granted set for the rest of the run.
 */

/** MCP connector tools are configured by the operator and stay outside the stage gate. */
export function isToolGated(tool: string): boolean {
  return !tool.startsWith("mcp_");
}

export function isToolAllowedInStage(tool: string, stage: StageId, granted?: ReadonlySet<string>): boolean {
  if (!isToolGated(tool)) return true;
  return stageAllowsTool(stage, tool) || Boolean(granted?.has(tool));
}

export function filterToolsForStage<T>(
  tools: Record<string, T>,
  stage: StageId,
  granted?: ReadonlySet<string>
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (isToolAllowedInStage(name, stage, granted)) out[name] = tool;
  }
  return out;
}

export function stageBlockedToolMessage(tool: string, stage: StageId): string {
  const def = stageDef(stage);
  return `Error: Tool '${tool}' is not available in stage ${def.index}/${STAGES.length} ${def.name}. Use this stage's tools, finish its gate checklist and call security_state advance_stage, or ask the operator with request_stage_tools (tools: ["${tool}"], reason: "...").`;
}
