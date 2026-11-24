import test from "node:test";
import assert from "node:assert/strict";
import { parseToolArguments, invalidToolArguments, validateToolArguments } from "../src/core/toolArguments";
import type { ToolDefinition } from "../src/core/types";

const tool = (parameters: ToolDefinition["parameters"]): ToolDefinition => ({
  name: "example", description: "example", parameters, execute: async () => "",
});

test("tool argument parser requires an object without coercion", () => {
  for (const raw of ["null", "[]", "0", '"x"', "{"]) assert.throws(() => parseToolArguments(raw));
  assert.deepEqual(parseToolArguments('{"content":""}'), { content: "" });
  assert.deepEqual(parseToolArguments(""), {});
});

test("tool validation checks nested fields, enums and finite numbers", () => {
  const example = tool({
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          properties: { role: { type: "string", enum: ["review"] }, limit: { type: "number" } },
          required: ["role"],
        },
      },
    },
  });
  assert.deepEqual(invalidToolArguments(example, { tasks: [{ role: "review", limit: 2 }] }), []);
  assert.ok(invalidToolArguments(example, { tasks: [{ role: "write", limit: Infinity }] }).length === 2);
  assert.match(invalidToolArguments(example, { tasks: [{}] }).join(), /role is required/);
});

test("unknown fields are rejected when the schema is closed", () => {
  const example = tool({
    type: "object",
    additionalProperties: false,
    properties: { domain: { type: "string" } },
    required: ["domain"],
  });
  assert.deepEqual(invalidToolArguments(example, { domain: "example.com" }), []);
  const diagnostics = validateToolArguments(example, { domain: "example.com", recursvie: true });
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, "UNKNOWN_FIELD");
  assert.equal(diagnostics[0].path, "/recursvie");
  assert.match(diagnostics[0].message, /recursvie/);
});

test("numeric, string, and array bounds are enforced with JSON Pointer paths", () => {
  const example = tool({
    type: "object",
    properties: {
      names: {
        type: "array",
        minItems: 1,
        maxItems: 2,
        uniqueItems: true,
        items: { type: "string", minLength: 3, maxLength: 5, pattern: "^[a-z]+$" },
      },
      concurrency: { type: "integer", minimum: 1, maximum: 50 },
      ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
      mode: { type: "string", const: "fast" },
    },
    required: ["names"],
  });
  assert.deepEqual(invalidToolArguments(example, { names: ["abc"], concurrency: 1, ratio: 0.5, mode: "fast" }), []);
  assert.deepEqual(validateToolArguments(example, { names: [] }).map(item => item.path), ["/names"]);
  assert.deepEqual(validateToolArguments(example, { names: ["ab"] }).map(item => item.path), ["/names/0"]);
  assert.deepEqual(validateToolArguments(example, { names: ["aaa", "aaa"] }).map(item => item.code), ["NOT_UNIQUE"]);
  assert.deepEqual(validateToolArguments(example, { names: ["aaa"], concurrency: 0 }).map(item => item.code), ["OUT_OF_RANGE"]);
  assert.deepEqual(validateToolArguments(example, { names: ["aaa"], concurrency: 1.5 }).map(item => item.code), ["WRONG_TYPE"]);
  assert.deepEqual(validateToolArguments(example, { names: ["aaa"], ratio: 1 }).map(item => item.code), ["OUT_OF_RANGE"]);
  assert.deepEqual(validateToolArguments(example, { names: ["aaa"], mode: "slow" }).map(item => item.code), ["INVALID_ENUM"]);
});

test("formats, unions, and local definitions resolve without mutating input", () => {
  const example = tool({
    type: "object",
    $defs: { host: { type: "string", format: "hostname", maxLength: 253 } },
    properties: {
      domain: { $ref: "#/$defs/host" },
      url: { type: "string", format: "uri" },
      transport: { oneOf: [{ type: "string", const: "tls" }, { type: "boolean" }] },
      severity: { type: "array", items: { type: "string", enum: ["low", "high"] } },
    },
    required: ["domain"],
  });
  const valid = { domain: "example.com", transport: false, severity: ["low"] };
  assert.deepEqual(invalidToolArguments(example, valid), []);
  assert.deepEqual(validateToolArguments(example, { domain: "not a host" }).map(item => item.code), ["INVALID_FORMAT"]);
  assert.deepEqual(validateToolArguments(example, { domain: "example.com", url: "not a url" }).map(item => item.code), ["INVALID_FORMAT"]);
  assert.deepEqual(validateToolArguments(example, { domain: "example.com", transport: 5 }).map(item => item.code), ["NO_MATCH"]);
  assert.deepEqual(validateToolArguments(example, { domain: "example.com", severity: ["medium"] }).map(item => item.code), ["INVALID_ENUM"]);

  const before = structuredClone(valid);
  validateToolArguments(example, valid);
  assert.deepEqual(valid, before);
});

test("diagnostics stay bounded and every entry carries a correction hint", () => {
  const example = tool({
    type: "object",
    additionalProperties: false,
    properties: { value: { type: "string" } },
  });
  const args = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`k${index}`, index]));
  const diagnostics = validateToolArguments(example, args);
  assert.ok(diagnostics.length > 0 && diagnostics.length <= 20);
  for (const item of diagnostics) {
    assert.match(item.path, /^\//);
    assert.ok(item.message.length > 0);
    assert.ok(item.correction.length > 0);
  }
});
