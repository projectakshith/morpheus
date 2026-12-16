import test from "node:test";
import assert from "node:assert/strict";
import { filterToolsForStage, isToolAllowedInStage, isToolGated, stageBlockedToolMessage } from "../src/security/campaign/gating";
import { createRequestStageToolsTool } from "../src/tools/stageTools";
import type { ToolDefinition } from "../src/core/types";

function fakeTools(names: string[]): Record<string, ToolDefinition> {
  return Object.fromEntries(names.map((name) => [name, {
    name,
    description: "",
    parameters: { type: "object", properties: {} },
    execute: async () => "",
  }])) as Record<string, ToolDefinition>;
}

test("stage gate filters attack tools to the active stage surface", () => {
  const tools = fakeTools(["security_state", "field_guide", "http_probe", "subdomains_passive", "injection_probe", "mcp_status"]);
  const passive = filterToolsForStage(tools, "passive");
  assert.ok(passive.security_state);
  assert.ok(passive.field_guide);
  assert.ok(passive.subdomains_passive);
  assert.equal(passive.http_probe, undefined);
  assert.equal(passive.injection_probe, undefined);
  assert.ok(passive.mcp_status, "operator-configured MCP tools stay outside the gate");

  const validate = filterToolsForStage(tools, "validate");
  assert.ok(validate.http_probe);
  assert.ok(validate.injection_probe);
  assert.equal(validate.subdomains_passive, undefined);
});

test("operator grants unlock specific tools without changing the stage policy", () => {
  const granted = new Set(["http_probe"]);
  assert.equal(isToolAllowedInStage("http_probe", "passive"), false);
  assert.equal(isToolAllowedInStage("http_probe", "passive", granted), true);
  assert.equal(isToolAllowedInStage("injection_probe", "passive", granted), false);
  assert.equal(isToolGated("mcp_seraph_search"), false);
  assert.equal(isToolGated("http_probe"), true);
  assert.match(stageBlockedToolMessage("http_probe", "passive"), /not available in stage 1\/8 PASSIVE OSINT/);
  assert.match(stageBlockedToolMessage("http_probe", "passive"), /request_stage_tools/);
});

test("request_stage_tools asks the operator and grants only on allow", async () => {
  const granted: string[] = [];
  const requests: Array<{ tools: string[]; reason: string; stage: string }> = [];
  let decision: "allow" | "deny" = "allow";
  const tool = createRequestStageToolsTool({
    stage: () => "passive",
    approve: async (request) => { requests.push({ tools: request.tools, reason: request.reason, stage: request.stage }); return decision; },
    grant: (names) => { granted.push(...names); },
    exists: (name) => ["http_probe", "injection_probe"].includes(name),
  });
  const out = async (args: Record<string, unknown>) => {
    const result = await tool.execute(args, process.cwd());
    return typeof result === "string" ? result : result.output;
  };

  const allowed = await out({ tools: ["http_probe"], reason: "confirm the open redirect" });
  assert.match(allowed, /Granted for this run: http_probe/);
  assert.deepEqual(granted, ["http_probe"]);
  assert.equal(requests[0].stage, "passive");

  decision = "deny";
  const denied = await out({ tools: ["injection_probe"], reason: "test SQLi" });
  assert.match(denied, /Denied by operator/);
  assert.deepEqual(granted, ["http_probe"], "denied tools are not granted");

  const before = requests.length;
  assert.match(await out({ tools: ["nope_tool"], reason: "x" }), /unknown tool/);
  assert.match(await out({ tools: [], reason: "x" }), /non-empty list/);
  assert.match(await out({ tools: ["http_probe"], reason: " " }), /reason is required/);
  assert.equal(requests.length, before, "invalid requests never reach the operator");
});
