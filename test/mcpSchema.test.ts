import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMcpToolSchema } from "../src/tools/mcp";

test("MCP schema normalization preserves JSON Schema constraints", () => {
  const source = {
    type: "object",
    properties: {
      query: { type: "string", minLength: 3 },
      mode: { enum: ["fast", "safe"] },
    },
    required: ["query"],
    additionalProperties: false,
    oneOf: [{ required: ["query"] }, { required: ["mode"] }],
    $defs: { requestId: { type: "string", pattern: "^[a-f0-9]+$" } },
  };

  assert.deepEqual(normalizeMcpToolSchema(source), source);
});

test("CUA schema normalization removes hidden top-level fields and their requirements", () => {
  const schema = normalizeMcpToolSchema({
    type: "object",
    properties: {
      target: { type: "object", description: "Internal target" },
      session: { type: "string" },
      query: { type: "string", description: "q".repeat(300) },
    },
    required: ["target", "session", "query"],
    additionalProperties: false,
  }, true);

  assert.deepEqual(Object.keys(schema.properties), ["query"]);
  assert.deepEqual(schema.required, ["query"]);
  assert.equal(schema.additionalProperties, false);
  assert.ok((schema.properties.query.description?.length ?? 0) < 300);
});
