import type { ToolDefinition, ToolParameterSchema } from "./types";

export function parseToolArguments(raw: string): Record<string, unknown> {
  const args: unknown = JSON.parse(raw || "{}");
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return args as Record<string, unknown>;
}

/** Validate declared primitive types and nested fields without coercing model input.
 * Remote servers remain responsible for JSON Schema features such as $ref/oneOf.
 */
export function invalidToolArguments(tool: ToolDefinition, args: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const visit = (value: unknown, schema: ToolParameterSchema, location: string): void => {
    if (errors.length >= 10) return;
    const matches = (type: string): boolean => {
      switch (type) {
        case "null": return value === null;
        case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
        case "array": return Array.isArray(value);
        case "integer": return typeof value === "number" && Number.isSafeInteger(value);
        case "number": return typeof value === "number" && Number.isFinite(value);
        case "string": return typeof value === "string";
        case "boolean": return typeof value === "boolean";
        default: return true;
      }
    };
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (schema.type && !types.some(matches)) {
      errors.push(`${location} must be ${types.join(" or ")}`);
      return;
    }
    if (schema.enum && !schema.enum.includes(value as string)) errors.push(`${location} must match a declared enum value`);
    if (Array.isArray(value) && schema.items) {
      value.forEach((item, index) => visit(item, schema.items!, `${location}[${index}]`));
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const object = value as Record<string, unknown>;
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(object, key)) errors.push(`${location}.${key} is required`);
      }
      for (const [key, child] of Object.entries(schema.properties ?? {})) {
        if (Object.hasOwn(object, key)) visit(object[key], child, `${location}.${key}`);
      }
    }
  };
  visit(args, tool.parameters, "arguments");
  return errors;
}
