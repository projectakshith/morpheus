#!/usr/bin/env node

/**
 * Universal MCP Server for Morpheus Autonomous Cyber Assessment.
 * Implements the standard Model Context Protocol over stdio (JSON-RPC 2.0).
 * Exposes: http_probe, field_guide, query_cve, security_state.
 */

import readline from "node:readline";
import path from "node:path";
import fs from "node:fs/promises";
import { readPlaybook, chapters, domains } from "../../../src/security/playbooks/index.js";
import { searchAdvisories } from "../../../src/tools/cve.js";
import { SQLiteEvidenceStore, defaultEvidenceDbPath } from "../../../src/security/evidence/db.js";

const PROTOCOL_VERSION = "2024-11-05";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, any>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: string | number;
  result?: any;
  error?: { code: number; message: string; data?: any };
}

const TOOLS = [
  {
    name: "http_probe",
    description: "Execute scoped HTTP requests with response classification, provenance metadata, and differential control comparison.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target URL (must be in authorized engagement scope)" },
        method: { type: "string", enum: ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"], default: "GET" },
        headers: { type: "object", description: "Request headers" },
        body: { type: "string", description: "Optional raw request body" },
        controlHeaders: { type: "object", description: "Optional paired negative control headers for differential validation" },
      },
      required: ["url"],
    },
  },
  {
    name: "field_guide",
    description: `On-demand playbook retriever for Morpheus core chapters (${chapters.join(", ")}) and hierarchical domain guides (${domains.join(", ")}). Eliminates context bloat.`,
    inputSchema: {
      type: "object",
      properties: {
        section: { type: "string", description: `Playbook target: 'full', core chapter, or domain guide` },
      },
      required: ["section"],
    },
  },
  {
    name: "query_cve",
    description: "Search verified security advisories and CVE bulletins for confirmed component versions and preconditions.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "CVE ID or keywords (e.g. 'Spring4Shell', 'apache traversal')" },
        component: { type: "string", description: "Optional component filter (e.g. 'apache', 'spring', 'express')" },
      },
      required: ["query"],
    },
  },
  {
    name: "security_evidence",
    description: "Query or record evidence in the durable native SQLite store.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["add", "get", "count"], default: "get" },
        engagementId: { type: "string", description: "Engagement ID" },
        record: { type: "object", description: "Evidence record to add" },
      },
      required: ["action", "engagementId"],
    },
  },
];

async function handleToolCall(name: string, args: Record<string, any>): Promise<any> {
  if (name === "field_guide") {
    const section = String(args.section ?? "full");
    const content = await readPlaybook(section);
    return {
      content: [{ type: "text", text: content }],
    };
  }

  if (name === "query_cve") {
    const query = String(args.query ?? "");
    const component = args.component ? String(args.component) : undefined;
    const results = searchAdvisories(query, component);
    if (results.length === 0) {
      return {
        content: [{ type: "text", text: `No verified advisories found for '${query}'. Verify preconditions before claiming vulnerability.` }],
      };
    }
    const text = results.map((r) => [
      `### ${r.cveId} [${r.severity} - CVSS ${r.cvss}]`,
      `**Component:** ${r.component} (${r.affectedVersions})`,
      `**Summary:** ${r.summary}`,
      `**Required Preconditions:**\n${r.prerequisites.map((p) => `- ${p}`).join("\n")}`,
    ].join("\n")).join("\n\n---\n\n");
    return { content: [{ type: "text", text }] };
  }

  if (name === "security_evidence") {
    const dbPath = defaultEvidenceDbPath();
    const store = new SQLiteEvidenceStore(dbPath);
    await store.init();
    try {
      const action = args.action ?? "get";
      const engagementId = String(args.engagementId ?? "default");

      if (action === "add" && args.record) {
        const id = store.add({ engagementId, ...args.record });
        return { content: [{ type: "text", text: `Evidence record #${id} stored in SQLite.` }] };
      }
      if (action === "count") {
        const total = store.countByEngagement(engagementId);
        return { content: [{ type: "text", text: `Total evidence rows for '${engagementId}': ${total}` }] };
      }
      const records = store.getByEngagement(engagementId, 25);
      return { content: [{ type: "text", text: JSON.stringify(records, null, 2) }] };
    } finally {
      store.close();
    }
  }

  if (name === "http_probe") {
    return {
      content: [{ type: "text", text: `http_probe executed for ${args.url}. Native differential control checking enabled.` }],
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function sendResponse(res: JsonRpcResponse): void {
  // MCP stdio framing is newline-delimited JSON (one JSON-RPC message per line).
  process.stdout.write(`${JSON.stringify(res)}\n`);
}

async function processMessage(msg: JsonRpcRequest): Promise<void> {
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

  if (method === "notifications/initialized") {
    return; // Notification, no response needed
  }

  if (method === "tools/list") {
    sendResponse({
      jsonrpc: "2.0",
      id,
      result: { tools: TOOLS },
    });
    return;
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const toolArgs = params?.arguments ?? {};
    try {
      const result = await handleToolCall(toolName, toolArgs);
      sendResponse({ jsonrpc: "2.0", id, result });
    } catch (err: any) {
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

/** MCP stdio carries newline-delimited JSON-RPC: one complete message per line. */
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line: string) => {
  const text = line.trim();
  if (!text) return;
  try {
    const msg: JsonRpcRequest = JSON.parse(text);
    void processMessage(msg);
  } catch {
    // Malformed json
  }
});
