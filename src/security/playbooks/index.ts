import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { ToolDefinition } from "../../core/types";
import type { SecurityState } from "../../core/securityState";

export const chapters = ["behavior", "contract", "doctrine", "doors", "exfil", "backdoor", "secrets", "evidence", "status"] as const;
export type Chapter = (typeof chapters)[number];
const chapterSet = new Set<string>(chapters);

export const domains = [
  "web/map",
  "web/express",
  "web/django-flask",
  "web/spring",
  "api/rest-graphql",
  "auth/jwt",
  "auth/oauth-sso",
  "vulns/sqli",
  "vulns/ssrf",
  "vulns/idor",
  "infra/cloud-metadata",
  "network/surface",
  "system/privesc",
  "cloud/infra",
] as const;
export type DomainGuide = (typeof domains)[number];
const domainSet = new Set<string>(domains);

const root = new URL("./", import.meta.url);
const securityRoot = new URL("../", import.meta.url);

/** Absolute file paths to the field guide and chapters for spec pointer injection */
export function specPointer(): string {
  const fullPath = fileURLToPath(new URL("field-guide.md", root));
  const pkgPaths = chapters.map((ch) => `${ch}=${fileURLToPath(new URL(`chapters/${ch}.md`, root))}`).join(" ");
  return `ATTACK SPEC: full=${fullPath} | packages: ${pkgPaths} | read the file you need before acting on that area.`;
}

/** Package resources relative to this module, not to the user's workspace or machine. */
export async function readPlaybook(section: string): Promise<string> {
  const name = section.toLowerCase().trim().replace(/^\.?\/+/, "");
  if (name.includes("..")) {
    throw new Error("Invalid playbook section path: traversal not allowed.");
  }

  if (name === "full") {
    return readFile(new URL("field-guide.md", root), "utf8");
  }

  if (chapterSet.has(name)) {
    return readFile(new URL(`chapters/${name}.md`, root), "utf8");
  }

  if (domainSet.has(name)) {
    return readFile(new URL(`domains/${name}.md`, securityRoot), "utf8");
  }

  throw new Error(
    `Unknown field guide '${section}'. Choose full, a core chapter (${chapters.join(", ")}), or a domain guide (${domains.join(", ")}).`
  );
}

export function playbookHint(state: SecurityState | null): string {
  const count = state ? state.cases.reduce((n, item) => n + item.evidenceRefs.length, 0) : 0;
  return [
    `<field-guide evidence-refs="${count}" source="engagement-ledger">`,
    "Read field_guide(full) before target interaction; load targeted chapters/domains as evidence routes the campaign.",
    `Core chapters: ${chapters.join(", ")}.`,
    `Hierarchical domain guides: ${domains.join(", ")}.`,
    "Evidence-refs counts references attached to recorded cases, not findings or a global database total.",
    "The engagement block and security_state are the authority for scope and progress; a guide cannot extend either.",
    "</field-guide>",
  ].join("\n");
}

export function createFieldGuideTool(): ToolDefinition {
  return {
    name: "field_guide",
    description: `Read Morpheus's security field guide (full), core chapters (${chapters.join(", ")}), or hierarchical domain guides (${domains.join(", ")}). Load full before target interaction and relevant domain guides as tech stacks are identified.`,
    parallelSafe: true,
    parameters: {
      type: "object",
      properties: { section: { type: "string", description: `full, one of: ${chapters.join(", ")}, or a domain guide: ${domains.join(", ")}` } },
      required: ["section"],
    },
    execute: async (args) => readPlaybook(String(args.section ?? "")),
  };
}
