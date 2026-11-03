import test from "node:test";
import assert from "node:assert/strict";
import { parseToolArguments, invalidToolArguments } from "../src/core/toolArguments";
import type { ToolDefinition } from "../src/core/types";

test("tool argument parser requires an object without coercion", () => {
  for (const raw of ["null", "[]", "0", '"x"', "{"]) assert.throws(() => parseToolArguments(raw));
  assert.deepEqual(parseToolArguments('{"content":""}'), { content: "" });
});

test("tool validation checks nested fields, enums and finite numbers", () => {
  const tool: ToolDefinition = {
    name: "example", description: "example",
    parameters: { type: "object", properties: { tasks: { type: "array", items: { type: "object", properties: { role: { type: "string", enum: ["review"] }, limit: { type: "number" } }, required: ["role"] } } } },
    execute: async () => "",
  };
  assert.deepEqual(invalidToolArguments(tool, { tasks: [{ role: "review", limit: 2 }] }), []);
  assert.ok(invalidToolArguments(tool, { tasks: [{ role: "write", limit: Infinity }] }).length === 2);
  assert.match(invalidToolArguments(tool, { tasks: [{}] }).join(), /role is required/);
});
