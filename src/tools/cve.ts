import type { ToolDefinition } from "../core/types";

export interface CveRecord {
  cveId: string;
  sourceUrl: string;
  component: string;
  affectedVersions: string;
  cvss: number;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  summary: string;
  prerequisites: string[];
}

/**
 * Small, curated offline advisory catalog. Results are reference material, not
 * proof that a deployment is affected or that the catalog is complete/current.
 */
const VERIFIED_ADVISORIES: CveRecord[] = [
  {
    cveId: "CVE-2021-41773",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2021-41773",
    component: "apache",
    affectedVersions: "2.4.49",
    cvss: 7.5,
    severity: "HIGH",
    summary: "Path traversal and remote code execution flaw in Apache HTTP Server 2.4.49 due to insufficient URL path normalization.",
    prerequisites: ["Apache HTTP Server 2.4.49", "<Directory /> Require all granted or mod_cgi enabled"],
  },
  {
    cveId: "CVE-2021-42013",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2021-42013",
    component: "apache",
    affectedVersions: "2.4.49, 2.4.50",
    cvss: 9.8,
    severity: "CRITICAL",
    summary: "Incomplete fix for CVE-2021-41773 in Apache HTTP Server 2.4.50 allowing double-encoded path traversal and RCE.",
    prerequisites: ["Apache HTTP Server 2.4.49 or 2.4.50", "Require all granted or mod_cgi enabled"],
  },
  {
    cveId: "CVE-2022-22965",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2022-22965",
    component: "spring",
    affectedVersions: "Spring Framework 5.3.0 to 5.3.17, 5.2.0 to 5.2.19",
    cvss: 9.8,
    severity: "CRITICAL",
    summary: "Spring4Shell: RCE via data binding class loader access when running on JDK 9+ packaged as a traditional WAR on Tomcat.",
    prerequisites: ["JDK 9+", "Spring Framework < 5.3.18 or < 5.2.20", "Packaged as traditional WAR", "spring-webmvc or spring-webflux dependency"],
  },
  {
    cveId: "CVE-2022-22947",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2022-22947",
    component: "spring-cloud-gateway",
    affectedVersions: "Spring Cloud Gateway < 3.1.1, < 3.0.7",
    cvss: 10.0,
    severity: "CRITICAL",
    summary: "Code injection and RCE via Spring Expression Language (SpEL) in Spring Cloud Gateway actuator routes.",
    prerequisites: ["Gateway actuator endpoint enabled, exposed, and unauthenticated"],
  },
  {
    cveId: "CVE-2021-44228",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2021-44228",
    component: "log4j",
    affectedVersions: "Log4j 2.0-beta9 to 2.14.1",
    cvss: 10.0,
    severity: "CRITICAL",
    summary: "Log4Shell: JNDI lookup injection in logged message strings allowing remote code execution via LDAP/RMI callbacks.",
    prerequisites: ["Log4j2 < 2.15.0", "User-controlled input logged by application", "Outbound network reachability"],
  },
  {
    cveId: "CVE-2023-44487",
    sourceUrl: "https://nvd.nist.gov/vuln/detail/CVE-2023-44487",
    component: "http2",
    affectedVersions: "Multiple implementations (nginx, envoy, node)",
    cvss: 7.5,
    severity: "HIGH",
    summary: "HTTP/2 Rapid Reset: Resource exhaustion via rapid stream reset frames.",
    prerequisites: ["HTTP/2 protocol enabled on edge gateway"],
  },
];

export function searchAdvisories(query: string, component?: string): CveRecord[] {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const c = (component ?? "").toLowerCase().trim();
  return VERIFIED_ADVISORIES.filter((record) => {
    const matchesComp = !c || record.component.toLowerCase().includes(c);
    const searchable = `${record.cveId} ${record.component} ${record.summary} ${record.affectedVersions}`.toLowerCase();
    const matchesQuery = terms.every((term) => searchable.includes(term));
    return matchesComp && matchesQuery;
  });
}

export function createQueryCveTool(): ToolDefinition {
  return {
    name: "query_cve",
    description:
      "Search a small curated offline advisory catalog. It may be incomplete or stale; results are reference material and do not establish that a deployment is vulnerable. Verify against primary sources before reporting.",
    parallelSafe: true,
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "CVE ID (e.g. CVE-2022-22965) or keywords (e.g. 'spring actuator', 'apache traversal')",
        },
        component: {
          type: "string",
          description: "Optional component filter (e.g. 'apache', 'spring', 'express', 'log4j')",
        },
      },
      required: ["query"],
    },
    execute: async (args) => {
      const query = String(args.query ?? "");
      const component = args.component ? String(args.component) : undefined;
      const results = searchAdvisories(query, component);

      if (results.length === 0) {
        return `No match in the limited offline catalog for '${query}'${component ? ` for component '${component}'` : ""}. This does not establish whether a vulnerability exists.`;
      }

      const formatted = results.map((r) => [
        `### ${r.cveId} [${r.severity} - CVSS ${r.cvss}]`,
        `**Component:** ${r.component} (${r.affectedVersions})`,
        `**Source:** ${r.sourceUrl}`,
        `**Summary:** ${r.summary}`,
        `**Required Preconditions:**\n${r.prerequisites.map((p) => `- ${p}`).join("\n")}`,
      ].join("\n")).join("\n\n---\n\n");

      return `Found ${results.length} match(es) in the limited offline catalog; verify details against primary sources:\n\n${formatted}`;
    },
  };
}
