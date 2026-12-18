import { STAGE_IDS, type CampaignEventKind, type StageId } from "./types";

/**
 * The offensive roadmap as data. This is the single canonical stage list: the
 * HUD, the campaign digest, the tool gate and `security_state.advance_stage`
 * all read from here, so a stage label can never drift from what the harness
 * actually enforces.
 *
 * Tools are cumulative per stage where noted, but each stage declares the exact
 * surface the model is offered while it is the active stage. `ALWAYS_ON_TOOLS`
 * are present in every stage. A model that needs a tool from another stage has
 * one operator-controlled path: `request_stage_tools`.
 */
export interface StageChecklistDef {
  id: string;
  label: string;
}

export interface StageDef {
  id: StageId;
  index: number;
  name: string;
  goal: string;
  /** Checklist items the model should be able to mark done before exit. */
  checklist: StageChecklistDef[];
  /**
   * At least one of these event kinds must have been recorded while this stage
   * was active before the gate will allow advancing. Empty means "checklist
   * alone is enough".
   */
  requires: CampaignEventKind[];
  /** Tool names (or `prefix_*` globs) offered during this stage, on top of ALWAYS_ON_TOOLS. */
  tools: string[];
  /** Tools explicitly denied even if a pack or pattern would offer them. */
  deny?: string[];
}

/** Available in every stage: state, recall, scope, and operator communication. */
export const ALWAYS_ON_TOOLS: readonly string[] = [
  "security_state",
  "field_guide",
  "campaign_log",
  "ask_questions",
  "arm_engagement",
  "provider_status",
  "provider_install_plan",
  "query_cve",
  "load_skill",
  "manage_task",
  "record_finding",
  "bash",
  "delegate_tasks",
  "request_stage_tools",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "grep_code",
  "outline_code",
];

const RECON_ROUTE_TOOLS = [
  "security_recon",
  "dns_resolve",
  "dns_verify",
  "http_verify",
  "network_ports",
  "network_services",
  "tls_assess",
  "http_probe",
  "web_content_discovery",
  "web_crawl",
  "web_server_audit",
  "subdomains_passive",
  "osint_ctlogs",
  "osint_wayback",
  "internet_assets",
];

const VALIDATION_TOOLS = [
  "http_probe",
  "http_verify",
  "injection_probe",
  "ssrf_probe",
  "auth_jwt_attack",
  "jwt_verify",
  "auth_session_matrix",
  "api_graphql",
  "api_operations",
  "api_websocket",
  "web_param_mining",
  "web_content_discovery",
  "web_js_mining",
  "web_crawl",
  "oob_callbacks",
  "security_recon",
  "dns_verify",
  "tls_assess",
  "web_server_audit",
  "browser_render",
];

const REPORT_STAGE_TOOLS = ["security_state", "campaign_log", "field_guide", "query_cve"];

export const STAGES: readonly StageDef[] = [
  {
    id: "scope",
    index: 0,
    name: "SCOPE",
    goal: "Confirm the authorized envelope and record the objective and success evidence.",
    checklist: [
      { id: "objective", label: "Objective and success evidence recorded" },
      { id: "scope", label: "Authorized hosts, methods, rate and expiry confirmed" },
    ],
    requires: [],
    tools: [],
  },
  {
    id: "passive",
    index: 1,
    name: "PASSIVE OSINT",
    goal: "Collect candidate assets from third-party and historical sources without sending traffic to the target.",
    checklist: [
      { id: "ct-logs", label: "Certificate transparency / CT logs checked" },
      { id: "wayback", label: "Wayback and historical URLs reviewed" },
      { id: "dns-history", label: "Subdomain candidates collected from passive sources" },
      { id: "artifacts", label: "Local artifacts and supply-chain metadata checked" },
    ],
    requires: [],
    tools: [
      "subdomains_passive",
      "osint_ctlogs",
      "osint_wayback",
      "internet_assets",
      "data_artifact_hunt",
    ],
    deny: ["http_probe", "http_verify", "network_ports", "network_services", "sqlmap", "ffuf", "nuclei"],
  },
  {
    id: "enumerate",
    index: 2,
    name: "ENUMERATE",
    goal: "Resolve candidates and map the live surface: DNS, ports, TLS, virtual hosts, routes and tech fingerprints.",
    checklist: [
      { id: "dns", label: "DNS records resolved and attributed" },
      { id: "ports", label: "Ports / services / TLS assessed" },
      { id: "vhosts", label: "Virtual hosts identified" },
      { id: "routes", label: "Route and content catalog collected" },
      { id: "tech", label: "Initial stack and header fingerprint recorded" },
    ],
    requires: ["asset.found", "surface.mapped"],
    tools: RECON_ROUTE_TOOLS,
  },
  {
    id: "fingerprint",
    index: 3,
    name: "FINGERPRINT",
    goal: "Turn observed surface facts (headers, cookies, bodies, JS bundles, TLS) into an exact stack fingerprint.",
    checklist: [
      { id: "headers", label: "Server / framework / language facts recorded" },
      { id: "cookies", label: "Session and cookie names captured" },
      { id: "js", label: "JS bundles and frontend framework mined" },
      { id: "waf", label: "WAF / CDN / edge behavior noted" },
    ],
    requires: ["fingerprint.recorded", "surface.mapped"],
    tools: [
      "http_probe",
      "http_verify",
      "web_server_audit",
      "web_js_mining",
      "web_content_discovery",
      "web_crawl",
      "tls_assess",
      "browser_render",
      "api_spec_import",
      "api_spec_lint",
      "security_recon",
      "dns_verify",
    ],
  },
  {
    id: "model",
    index: 4,
    name: "MODEL & RANK",
    goal: "Build the attributed map, select context packs from the fingerprint, rank falsifiable hypotheses with controls.",
    checklist: [
      { id: "map", label: "Attributed asset and trust-boundary map updated" },
      { id: "packs", label: "Context packs and CVE leads selected from the fingerprint" },
      { id: "hypotheses", label: "Ranked hypotheses with preconditions and controls recorded" },
    ],
    requires: ["hypothesis.added", "case.updated"],
    tools: REPORT_STAGE_TOOLS,
  },
  {
    id: "validate",
    index: 5,
    name: "VALIDATE",
    goal: "Test one hypothesis at a time with a control; promote only to the state the evidence earns.",
    checklist: [
      { id: "controls", label: "At least one hypothesis tested with a negative control" },
      { id: "results", label: "Results recorded: confirmed, rejected or inconclusive" },
    ],
    requires: ["case.updated", "hypothesis.added"],
    tools: VALIDATION_TOOLS,
  },
  {
    id: "impact",
    index: 6,
    name: "IMPACT",
    goal: "Demonstrate the smallest reproducible impact, chain only observed transitions, record confirmed findings.",
    checklist: [
      { id: "proof", label: "Minimal proof captured with verbatim evidence" },
      { id: "chain", label: "Demonstrated transitions chained or explicitly stopped" },
      { id: "findings", label: "Confirmed findings recorded with rationale" },
    ],
    requires: ["finding.added", "finding.promoted", "case.updated"],
    tools: [...VALIDATION_TOOLS, "web_traffic_record", "api_spec_import", "api_spec_lint"],
  },
  {
    id: "report",
    index: 7,
    name: "REPORT",
    goal: "Consolidate evidence, coverage, gaps and blockers into the final report.",
    checklist: [
      { id: "ledger", label: "Coverage, findings and open items finalised" },
      { id: "report", label: "Security report written" },
    ],
    requires: ["ledger.write"],
    tools: REPORT_STAGE_TOOLS,
  },
];

const stageById = new Map<StageId, StageDef>(STAGES.map((stage) => [stage.id, stage]));

export function stageDef(id: StageId): StageDef {
  return stageById.get(id) ?? STAGES[0];
}

export function stageIndex(id: StageId): number {
  return stageDef(id).index;
}

export function nextStage(id: StageId): StageId | null {
  const index = stageIndex(id);
  return STAGES[index + 1]?.id ?? null;
}

/** True when `tool` is offered by `stage` (or is always-on), honoring wildcard patterns and denies. */
export function stageAllowsTool(stage: StageId, tool: string): boolean {
  if (ALWAYS_ON_TOOLS.includes(tool)) return true;
  const def = stageDef(stage);
  if (def.deny?.some((pattern) => matchesToolPattern(pattern, tool))) return false;
  return def.tools.some((pattern) => matchesToolPattern(pattern, tool));
}

export function matchesToolPattern(pattern: string, tool: string): boolean {
  if (pattern.endsWith("*")) return tool.startsWith(pattern.slice(0, -1));
  return pattern === tool;
}

/** The full resolved allowlist for a stage, always-on first. */
export function stageToolList(stage: StageId): string[] {
  const def = stageDef(stage);
  return [...new Set([...ALWAYS_ON_TOOLS, ...def.tools.filter((tool) => stageAllowsTool(stage, tool))])];
}

export { STAGE_IDS };
