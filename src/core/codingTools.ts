import type { ToolDefinition } from "./types";

const CORE_TOOLS = new Set(["bash", "read_file", "edit_file", "edit_files", "write_file", "list_dir", "outline_code"]);
const TOOL_GROUPS: Record<string, string[]> = {
  web: ["http_request", "uplink_search", "uplink_browse", "research_public_web"],
  history: ["history_search", "history_read"],
  task: ["task_state", "record_finding"],
  questions: ["ask_questions"],
  skills: ["load_skill"],
  workers: ["delegate_tasks"],
  status: ["mcp_status"],
};

export function createCodingToolCatalog(
  tools: Record<string, ToolDefinition>,
  activateComputerUse: () => void,
  skillCatalog: () => string,
  mcpServers: string[],
  loadMcp: () => Promise<Record<string, ToolDefinition>>,
) {
  const active = new Set(CORE_TOOLS);
  const availableGroups = [
    ...Object.entries(TOOL_GROUPS)
      .filter(([group, names]) => names.some(name => tools[name]) || (group === "status" && mcpServers.length > 0))
      .map(([group]) => group),
    ...mcpServers.map(server => `mcp:${server}`),
  ];
  const optionalNames = new Set(Object.values(TOOL_GROUPS).flat());
  const groupTools = (
    group: string,
    registeredMcp: Record<string, ToolDefinition>,
  ): ToolDefinition[] => group.startsWith("mcp:")
    ? Object.values(registeredMcp).filter(tool => tool.description.startsWith(`[MCP ${group.slice(4)}] `))
    : TOOL_GROUPS[group].flatMap(name => tools[name] ? [tools[name]] : []);
  const needsConnector = (group: string) => group === "status" || group.startsWith("mcp:");
  const loader: ToolDefinition = {
    name: "load_tools",
    description: "Reveal optional tools for the next model request. Prefer exact names when known, such as uplink_search, history_read, ask_questions, load_skill, or delegate_tasks. Use discover to find tool names without loading schemas; add a query for large connectors. Request several names together. Groups can load related tools in bulk.",
    parameters: {
      type: "object",
      properties: {
        names: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 16, uniqueItems: true },
        discover: { type: "string", enum: availableGroups },
        query: { type: "string", maxLength: 120 },
        group: { type: "string", enum: availableGroups },
        groups: {
          type: "array",
          items: { type: "string", enum: availableGroups },
          minItems: 1,
          uniqueItems: true,
        },
      },
      anyOf: [{ required: ["names"] }, { required: ["discover"] }, { required: ["group"] }, { required: ["groups"] }],
      additionalProperties: false,
    },
    execute: async args => {
      const selectedGroups = [...new Set([...(Array.isArray(args.groups) ? args.groups : []), ...(args.group ? [args.group] : [])])];
      const requestedNames = Array.isArray(args.names) ? args.names : [];
      const discovery = typeof args.discover === "string" ? args.discover : undefined;
      const groups = discovery ? [...selectedGroups, discovery] : selectedGroups;
      if (groups.some(group => !availableGroups.includes(group))) return "Error: Select an available tool group.";

      const needsMcp = groups.some(needsConnector) || requestedNames.some(name => typeof name === "string" && name.startsWith("mcp_"));
      const mcpTools = needsMcp ? await loadMcp() : {};
      const loaded = new Set<string>();
      const unavailable: string[] = [];
      for (const group of selectedGroups) {
        const members = groupTools(group, mcpTools);
        if (!members.length) unavailable.push(group);
        for (const tool of members) loaded.add(tool.name);
      }
      for (const name of requestedNames) {
        if (typeof name === "string" && ((optionalNames.has(name) && Object.hasOwn(tools, name)) || Object.hasOwn(mcpTools, name))) {
          loaded.add(name);
        } else {
          unavailable.push(String(name));
        }
      }
      for (const name of loaded) active.add(name);
      if ([...loaded].some(name => name.startsWith("mcp_cua_"))) activateComputerUse();
      const lines: string[] = [];
      if (loaded.size) lines.push(`Available on the next request: ${[...loaded].join(", ")}.`);
      if (unavailable.length) lines.push(`Unavailable groups or tools: ${unavailable.join(", ")}.`);
      if (loaded.has("load_skill")) lines.push(skillCatalog());
      if (discovery) {
        const terms = String(args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const matches = groupTools(discovery, mcpTools).filter(tool =>
          terms.every(term => `${tool.name} ${tool.description}`.toLowerCase().includes(term)),
        );
        lines.push(`Tool names in ${discovery} (${matches.length} matches; showing up to 12):`);
        for (const tool of matches.slice(0, 12)) {
          lines.push(`- ${tool.name}: ${tool.description.split("\n")[0].slice(0, 120)}`);
        }
      }
      return lines.length ? lines.join("\n") : "Error: Select tool names, groups, or a group to discover.";
    },
  };

  return {
    visible: () => {
      const selected = Object.fromEntries(Object.entries(tools).filter(([name]) => active.has(name)));
      if (selected.read_file) {
        const read = selected.read_file;
        selected.read_file = { ...read, description: read.description
          .replace("pass it as expectedHash to write_file or edit_file.", "Morpheus uses a visible read revision when a later edit omits expectedHash.")
          .replace("or grep_code", "or rg through bash") };
      }
      for (const name of ["edit_file", "write_file"]) {
        const write = selected[name];
        if (!write) continue;
        selected[name] = {
          ...write,
          description: name === "edit_file"
            ? "Replace exact literal text in one existing file. Read it first and omit expectedHash when its read result is visible. For independent replacements across multiple files, use one edit_files call."
            : write.description.replace("Existing files require expectedHash copied from a recent read_file result.", "Read an existing file before overwriting it."),
          parameters: { ...write.parameters, properties: {
            ...write.parameters.properties,
            expectedHash: {
              type: "string",
              description: "Optional override from read_file. If omitted, Morpheus uses a visible read revision for the same file when available. A stale revision is rejected.",
            },
          } },
        };
      }
      if (availableGroups.length) selected[loader.name] = loader;
      return selected;
    },
  };
}
