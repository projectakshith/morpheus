import type { ToolDefinition } from "../core/types";

export function createSubfinderTool(): ToolDefinition {
  return {
    name: "subfinder",
    description: "Passively enumerate subdomains (zero packets to target)",
    parameters: {
      type: "object",
      properties: { domain: { type: "string" } },
      required: ["domain"],
    },
    execute: async (args) => `[subfinder] domain: ${args.domain}`,
  };
}

export function createHttpxTool(): ToolDefinition {
  return {
    name: "httpx",
    description: "Probe targets for live HTTP services",
    parameters: {
      type: "object",
      properties: { targets: { type: "array", items: { type: "string" } } },
      required: ["targets"],
    },
    execute: async (args) => `[httpx] targets: ${Array.isArray(args.targets) ? args.targets.length : 0}`,
  };
}

export function createNucleiTool(): ToolDefinition {
  return {
    name: "nuclei",
    description: "Template-driven vulnerability scanning",
    parameters: {
      type: "object",
      properties: {
        targets: { type: "array", items: { type: "string" } },
        severity: { type: "array", items: { type: "string" } },
      },
      required: ["targets"],
    },
    execute: async (args) => `[nuclei] targets: ${Array.isArray(args.targets) ? args.targets.length : 0}`,
  };
}

export function createNaabuTool(): ToolDefinition {
  return {
    name: "naabu",
    description: "Fast port scanning",
    parameters: {
      type: "object",
      properties: { hosts: { type: "array", items: { type: "string" } } },
      required: ["hosts"],
    },
    execute: async (args) => `[naabu] hosts: ${Array.isArray(args.hosts) ? args.hosts.length : 0}`,
  };
}

export function createJwtHackTool(): ToolDefinition {
  return {
    name: "jwt_hack",
    description: "JWT token analysis and tampering",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["decode", "scan", "verify", "payload", "crack"] },
        token: { type: "string" },
      },
      required: ["mode", "token"],
    },
    execute: async (args) => `[jwt_hack] mode: ${args.mode}`,
  };
}

export const OFFENSIVE_SCANNERS = {
  subfinder: createSubfinderTool(),
  httpx: createHttpxTool(),
  nuclei: createNucleiTool(),
  naabu: createNaabuTool(),
  jwt_hack: createJwtHackTool(),
};
