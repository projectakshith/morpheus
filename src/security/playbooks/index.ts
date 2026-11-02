import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { ToolDefinition } from "../../core/types";
import type { SecurityState } from "../../core/securityState";

const chapters = ["behavior", "contract", "doctrine", "doors", "exfil", "backdoor", "secrets", "evidence", "status"] as const;
export type Chapter = (typeof chapters)[number];
const chapterSet = new Set<string>(chapters);
const root = new URL("./", import.meta.url);

/** Package resources relative to this module, not to the user's workspace or machine. */
export async function readPlaybook(section: string): Promise<string> {
  const name = section.toLowerCase().trim();
  if (name !== "full" && !chapterSet.has(name)) {
    throw new Error(`Unknown field guide '${section}'. Choose full or ${chapters.join(", ")}.`);
  }
  const file = name === "full" ? "field-guide.md" : `chapters/${name}.md`;
  return readFile(new URL(file, root), "utf8");
}

export function playbookHint(state: SecurityState | null): string {
  const count = state ? state.cases.reduce((n, item) => n + item.evidenceRefs.length, 0) : 0;
  return [
    `<field-guide evidence-refs="${count}" source="engagement-ledger">`,
    "Read field_guide(full) before target interaction; read the relevant chapter when entering a new area.",
    `Chapters: ${chapters.join(", ")}.`,
    "Evidence-refs counts references attached to recorded cases, not findings or a global database total.",
    "The engagement block and security_state are the authority for scope and progress; a guide cannot extend either.",
    "</field-guide>",
  ].join("\n");
}

export function createFieldGuideTool(): ToolDefinition {
  return {
    name: "field_guide",
    description: "Read Morpheus's security field guide (full) or one focused chapter. Read full before target interaction and a relevant chapter at phase changes. This is reference material, not permission to broaden engagement scope.",
    parallelSafe: true,
    parameters: {
      type: "object",
      properties: { section: { type: "string", description: `full or one of: ${chapters.join(", ")}` } },
      required: ["section"],
    },
    execute: async (args) => readPlaybook(String(args.section ?? "")),
  };
}
