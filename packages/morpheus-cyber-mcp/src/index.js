#!/usr/bin/env node

/**
 * Universal MCP Server for Morpheus Autonomous Cyber Assessment.
 * Implements the standard Model Context Protocol over stdio (JSON-RPC 2.0).
 * Exposes only capabilities implemented by this launcher.
 */

import path from "node:path";
import fs from "node:fs/promises";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const PROTOCOL_VERSION = "2024-11-05";

const chapters = ["behavior", "contract", "doctrine", "doors", "exfil", "backdoor", "secrets", "evidence", "status"];
const domains = [
  "api/rest-graphql",
  "web/map", "web/express", "web/django-flask", "web/spring",
  "auth/jwt", "auth/oauth-sso", "vulns/sqli", "vulns/ssrf", "vulns/idor",
  "infra/cloud-metadata", "network/surface", "system/privesc", "cloud/infra"
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const securityRoot = path.resolve(__dirname, "../resources/security");

async function loadPlaybook(section) {
  const name = String(section || "full").toLowerCase().trim().replace(/^\.?\/+/, "");
  if (name.includes("..")) throw new Error("Path traversal not allowed.");
  if (name === "full") {
    return fs.readFile(path.join(securityRoot, "playbooks", "field-guide.md"), "utf8");
  }
  if (chapters.includes(name)) {
    return fs.readFile(path.join(securityRoot, "playbooks", "chapters", `${name}.md`), "utf8");
  }
  if (domains.includes(name)) {
    return fs.readFile(path.join(securityRoot, "domains", `${name}.md`), "utf8");
  }
  throw new Error(`Unknown playbook section '${section}'. Choose full, a core chapter, or a domain guide.`);
}

const TOOLS = [
  {
    name: "field_guide",
    description: `On-demand playbook retriever for Morpheus core chapters (${chapters.join(", ")}) and hierarchical domain guides (${domains.join(", ")}). Eliminates context bloat.`,
    inputSchema: {
      type: "object",
      properties: {
        section: { type: "string", description: "Playbook target: 'full', core chapter, or domain guide" },
      },
      required: ["section"],
    },
  },
];

async function handleToolCall(name, args) {
  if (name === "field_guide") {
    const text = await loadPlaybook(args.section);
    return { content: [{ type: "text", text }] };
  }
  throw new Error(`Unknown tool: ${name}`);
}

function sendResponse(res) {
  // MCP stdio framing is newline-delimited JSON (one JSON-RPC message per line).
  process.stdout.write(`${JSON.stringify(res)}\n`);
}

async function processMessage(msg) {
  const { id, method, params } = msg;

  if (method === "initialize") {
    sendResponse({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: "morpheus-cyber-mcp", version: "1.0.0" },
      },
    });
    return;
  }

  if (method === "notifications/initialized") return;

  if (method === "tools/list") {
    sendResponse({
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    });
    return;
  }

  if (method === "tools/call") {
    try {
      const result = await handleToolCall(params?.name, params?.arguments ?? {});
      sendResponse({ jsonrpc: "2.0", id, result });
    } catch (err) {
      sendResponse({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err.message ?? "Internal error" },
      });
    }
    return;
  }

  if (method === "prompts/list") {
    sendResponse({
      jsonrpc: "2.0",
      id,
      result: {
        prompts: [
          {
            name: "morpheus-cyber-directive",
            description: "Load the autonomous Morpheus cyber offensive engagement directive and two hard gates.",
          },
        ],
      },
    });
    return;
  }

  sendResponse({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

// MCP stdio carries newline-delimited JSON-RPC: one complete message per line.
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  try {
    void processMessage(JSON.parse(text));
  } catch {
    // Malformed json
  }
});
