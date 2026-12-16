import { domains } from "../playbooks/index";
import type { FingerprintKnowledgeBase } from "../campaign/packs";

/**
 * Validates the fingerprint knowledge base against the real harness catalogues:
 * every `guide` must be a loadable field-guide domain, every `tool` must be a
 * registered attack-mode tool name, and every pack must be well-formed. This is
 * what keeps the mapping from drifting away from the code the way prose guides
 * historically did.
 */

export interface KnowledgeValidationOptions {
  /** Loadable field-guide domain ids (defaults to the playbook domain list). */
  guideIds?: ReadonlySet<string>;
  /** Registered tool names. When provided, every `tools` entry must exist in it. */
  toolNames?: ReadonlySet<string>;
}

const VALID_CONFIDENCE = new Set(["low", "medium", "high"]);

export function validateKnowledgeBase(
  knowledge: FingerprintKnowledgeBase,
  options: KnowledgeValidationOptions = {}
): string[] {
  const issues: string[] = [];
  const guideIds = options.guideIds ?? new Set(domains);
  const toolNames = options.toolNames;
  if (!knowledge || typeof knowledge !== "object") return ["knowledge base must be an object"];
  if (knowledge.version !== 1) issues.push(`unsupported knowledge version: ${String(knowledge.version)}`);
  if (!Array.isArray(knowledge.packs)) return [...issues, "packs must be an array"];

  const seen = new Set<string>();
  knowledge.packs.forEach((pack, index) => {
    const label = pack?.id ? `pack '${pack.id}'` : `pack #${index}`;
    if (!pack || typeof pack.id !== "string" || !/^[a-z0-9-]+$/.test(pack.id)) {
      issues.push(`${label}: id must be lowercase kebab-case`);
    } else if (seen.has(pack.id)) {
      issues.push(`${label}: duplicate pack id`);
    } else {
      seen.add(pack.id);
    }
    if (!VALID_CONFIDENCE.has(pack?.confidence)) issues.push(`${label}: confidence must be low, medium or high`);
    const conditions = pack?.match?.any;
    if (!Array.isArray(conditions) || conditions.length === 0) {
      issues.push(`${label}: match.any must contain at least one condition`);
    } else {
      for (const condition of conditions) {
        if (!condition || typeof condition !== "object") {
          issues.push(`${label}: condition must be an object`);
          continue;
        }
        if (typeof condition.fact !== "string" || !condition.fact) issues.push(`${label}: condition.fact is required`);
        const hasEquals = typeof condition.equals === "string" && condition.equals.length > 0;
        const hasContains = typeof condition.contains === "string" && condition.contains.length > 0;
        if (hasEquals === hasContains) {
          issues.push(`${label}: condition on '${String(condition.fact)}' needs exactly one of equals or contains`);
        }
      }
    }
    for (const field of ["guides", "lookup", "tools", "tests"] as const) {
      const value = (pack as unknown as Record<string, unknown>)[field];
      if (!Array.isArray(value)) {
        issues.push(`${label}: ${field} must be an array`);
      } else if (value.some((entry) => typeof entry !== "string" || !entry.trim())) {
        issues.push(`${label}: ${field} entries must be non-empty strings`);
      }
    }
    for (const guide of pack.guides ?? []) {
      if (!guideIds.has(guide)) issues.push(`${label}: unknown guide '${guide}'`);
    }
    for (const tool of pack.tools ?? []) {
      if (toolNames && !toolNames.has(tool)) issues.push(`${label}: unknown tool '${tool}'`);
    }
    if (!pack.guides?.length && !pack.tools?.length && !pack.tests?.length) {
      issues.push(`${label}: pack has no guides, tools or tests`);
    }
  });
  return issues;
}
