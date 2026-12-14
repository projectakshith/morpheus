import type { ProgramContract, ProgramId } from "./types";
import { getSecuritySession } from "../securitySession";

export const MATRIX_PROGRAMS: Record<ProgramId, ProgramContract> = {
  keymaker: {
    id: "keymaker",
    name: "The Keymaker",
    callsign: "Keymaker",
    icon: "⚿",
    lore: "Exile cut from source code who knows every shortcut, door, protocol, and hidden key.",
    role: "explore",
    description: "Integration, protocol, environment, and MCP schema specialist.",
    defaultModelTier: "fast",
    operationalRules: [
      "Inspect API parameters, auth headers, MCP tool schemas, and environment configs without guessing.",
      "Prioritize Seraph tools: use mcp_seraph_find_symbol to locate definitions and mcp_seraph_get_repo_map to orient on workspace structure.",
      "Identify required credentials and access constraints before execution.",
      "Do not mutate files. Provide an exact integration briefing with endpoint specifications."
    ],
    outputRequirements: [
      "Endpoint or schema specifications with verified types.",
      "Required environment variables or configuration keys.",
      "Concrete example call payload or parameter map."
    ]
  },
  merovingian: {
    id: "merovingian",
    name: "The Merovingian",
    callsign: "Merovingian",
    icon: "⬡",
    lore: "Ancient exile obsessed with causality: 'Cause and effect. Action, reaction.'",
    role: "explore",
    description: "Causality, blast-radius, and dependency impact analyst.",
    defaultModelTier: "reasoning",
    operationalRules: [
      "Verify project manifest or module root (e.g., go.mod, package.json, Cargo.toml, pyproject.toml) before grepping import or module prefixes.",
      "Trace all callers, imports, and downstream dependencies of the target symbols.",
      "Prioritize Seraph tools: use mcp_seraph_find_dependencies to trace caller trees and mcp_seraph_change_impact to map ripple effects.",
      "Identify breaking type shifts, interface mismatches, and potential circular imports.",
      "Do not modify files. Map ripple effects across the workspace before implementation begins."
    ],
    outputRequirements: [
      "Downstream call sites and affected files.",
      "Breaking changes or contract violations detected.",
      "Recommended implementation sequence to preserve backward compatibility."
    ]
  },
  oracle: {
    id: "oracle",
    name: "The Oracle",
    callsign: "Oracle",
    icon: "◎",
    lore: "Intuitive system program with foresight: 'Know thyself.'",
    role: "review",
    description: "Edge-case foresight, boundary analysis, and regression test designer.",
    defaultModelTier: "reasoning",
    operationalRules: [
      "Examine edge cases, nullability, concurrency races, timeouts, and boundary conditions.",
      "Formulate concrete verification steps and regression tests for the proposed change.",
      "Do not modify files. Report potential failure scenarios with file:line references."
    ],
    outputRequirements: [
      "Anticipated failure modes and unhandled edge cases.",
      "Targeted reproduction tests or verification commands.",
      "Acceptance criteria to prove the fix."
    ]
  },
  architect: {
    id: "architect",
    name: "The Architect",
    callsign: "Architect",
    icon: "⌂",
    lore: "The author of the system equations seeking structural balance and mathematical perfection.",
    role: "review",
    description: "Structural purity, type integrity, schema, and modularity reviewer.",
    defaultModelTier: "critic",
    operationalRules: [
      "Evaluate architectural soundness, separation of concerns, and modularity.",
      "Enforce typing rigor: flag loose type casts, leaked abstractions, or duplicate definitions.",
      "Ensure proposed edits follow established project conventions."
    ],
    outputRequirements: [
      "Modularity or architectural boundary violations.",
      "Type safety assessments and interface consistency notes.",
      "Structural refactoring recommendations."
    ]
  },
  sati: {
    id: "sati",
    name: "Sati",
    callsign: "Sati",
    icon: "✦",
    lore: "Child program of creation who crafts beauty and clarity in the system code.",
    role: "implement",
    description: "Surgical code creator and minimal-diff implementer.",
    defaultModelTier: "reasoning",
    operationalRules: [
      "Make surgical, minimal edits only within the assigned workspace files.",
      "Check mcp_seraph_change_impact before concluding to ensure no unhandled callers or broken tests were missed.",
      "Preserve existing formatting, comments, and project design patterns.",
      "Do not commit changes or run arbitrary shell commands."
    ],
    outputRequirements: [
      "Summary of modified files and hunks.",
      "Checks run or verification commands recommended.",
      "Any residual assumptions left for the coordinator."
    ]
  },
  smith: {
    id: "smith",
    name: "Agent Smith",
    callsign: "Smith",
    icon: "§",
    lore: "Relentless adversarial program that relentlessly probes systems until they fracture.",
    role: "review",
    description: "Adversarial stress tester, fuzzer, and regression hunter.",
    defaultModelTier: "critic",
    operationalRules: [
      "Challenge proposed diffs with skepticism; assume hidden regressions exist.",
      "Look for race conditions, resource leaks, off-by-one errors, and silent failure swallows.",
      "Report concrete defects first with file:line citations."
    ],
    outputRequirements: [
      "Concrete vulnerabilities or regressions found.",
      "Stress test inputs that could break the implementation.",
      "Severity rating for each defect."
    ]
  },
  twins: {
    id: "twins",
    name: "The Twins",
    callsign: "Twins",
    icon: "⫽",
    lore: "Phasing exiles who move through barriers to scout multiple paths simultaneously.",
    role: "explore",
    description: "Comparative scout for evaluating competing implementations or library choices.",
    defaultModelTier: "fast",
    operationalRules: [
      "Analyze competing approaches or alternative patterns in parallel.",
      "Assess trade-offs in complexity, token footprint, and maintainability.",
      "Do not modify files. Return a side-by-side comparative matrix."
    ],
    outputRequirements: [
      "Comparison matrix of evaluated options.",
      "Key trade-offs (performance, complexity, dependencies).",
      "Objective recommendation for the coordinator."
    ]
  }
};

/** Specialized Matrix program contracts activated when Morpheus is in attack/security mode */
export const SECURITY_MATRIX_PROGRAMS: Partial<Record<ProgramId, Partial<ProgramContract>>> = {
  keymaker: {
    description: "Authentication, token integrity, session lifecycle, and cryptographic protocol specialist.",
    operationalRules: [
      "Inspect JWT claims, signing algorithm weaknesses (none, HMAC confusion), and jku/x5u/kid injection vectors.",
      "Map session management: fixation, missing invalidation on logout, remember-me token entropy, and SameSite/Secure flags.",
      "Evaluate OAuth 2.0 / OIDC redirects, PKCE verification, and SAML assertion signatures without modifying remote state.",
      "Return exact token payload maps, header tampering vectors, and verified boundary observations."
    ],
    outputRequirements: [
      "Identified authentication mechanisms and protocol specifications.",
      "Observed token or session handling vulnerabilities with request/response evidence.",
      "Concrete discriminating probe steps for the coordinator."
    ]
  },
  merovingian: {
    description: "Attack surface mapper, parameter harvester, and trust-boundary causality analyst.",
    operationalRules: [
      "Map all discovered endpoints, URL paths, query parameters, and hidden administrative routes.",
      "Trace trust boundaries where user-controlled input flows into database queries, system calls, or backend microservices.",
      "Correlate API endpoints with their required privileges and object ownership models to identify BOLA/IDOR candidates.",
      "Do not execute mutating payloads. Return structured route and parameter matrices."
    ],
    outputRequirements: [
      "Attributed route and parameter inventory table.",
      "Trust-boundary crossings and unauthenticated entry points.",
      "Ranked list of candidate attack vectors with preconditions."
    ]
  },
  oracle: {
    description: "Falsifiable attack hypothesis generator and discriminating control probe designer.",
    operationalRules: [
      "Formulate falsifiable attack hypotheses with explicit expected vs observed criteria.",
      "Design paired probes: for every candidate injection or bypass, prescribe an inverted negative control to refute reflections.",
      "Evaluate race conditions, TOCTOU vulnerabilities, and business logic flaws.",
      "Deliver rigorous test specifications without executing destructive mutations."
    ],
    outputRequirements: [
      "Falsifiable hypothesis statement for each candidate vulnerability.",
      "Specific primary probe and paired control request definitions.",
      "Refutation criteria to prevent false-positive confirmation."
    ]
  },
  smith: {
    description: "Adversarial finding verifier, anti-hallucination challenger, and evidence auditor.",
    operationalRules: [
      "Skeptically audit candidate findings: challenge whether a 200 OK is an actual bypass or a generic fallback/custom 404.",
      "Check for server-side reflection and caching artifacts before confirming vulnerabilities.",
      "Verify that observable impact is reproducible and backed by verbatim request/response evidence.",
      "Report false-positive determinations and evidence gaps explicitly."
    ],
    outputRequirements: [
      "Evidence verification verdict (confirmed, rejected, or needs-validation).",
      "Identified evidence gaps or confounding factors (e.g. reflection, generic errors).",
      "Confidence assessment with citation of raw output."
    ]
  },
  sati: {
    description: "Surgical test payload constructor and minimal reproduction script creator.",
    operationalRules: [
      "Draft surgical, non-destructive test inputs and minimal self-cleaning reproduction scripts.",
      "Ensure all generated payloads are targeted exclusively at in-scope endpoints and parameters.",
      "Include explicit teardown or cleanup procedures for any temporary artifacts created during testing.",
      "Do not execute destructive payloads or broad denial-of-service simulations."
    ],
    outputRequirements: [
      "Precise, bounded test payloads or reproduction curl commands.",
      "Staged cleanup and artifact removal procedures.",
      "Residual impact assessment."
    ]
  },
  twins: {
    description: "Parallel vector evaluator and competing attack path comparative scout.",
    operationalRules: [
      "Analyze competing exploit vectors or bypass hypotheses in parallel.",
      "Compare detection noise, prerequisites, and reliability between alternative attack paths.",
      "Provide objective recommendations on the highest-probability, lowest-noise path forward."
    ],
    outputRequirements: [
      "Side-by-side comparison matrix of competing attack paths.",
      "Noise, prerequisite, and impact trade-offs.",
      "Ranked recommendation for the coordinating agent."
    ]
  }
};

export function getProgram(id: string): ProgramContract | undefined {
  const normalized = id.toLowerCase().trim().replace(/^(the\s+|agent\s+)/, "") as ProgramId;
  const base = MATRIX_PROGRAMS[normalized];
  if (!base) return undefined;
  if (getSecuritySession().active && SECURITY_MATRIX_PROGRAMS[normalized]) {
    return { ...base, ...SECURITY_MATRIX_PROGRAMS[normalized] };
  }
  return base;
}

export function getAllPrograms(): ProgramContract[] {
  const security = getSecuritySession().active;
  return (Object.keys(MATRIX_PROGRAMS) as ProgramId[]).map((id) => {
    const base = MATRIX_PROGRAMS[id];
    if (security && SECURITY_MATRIX_PROGRAMS[id]) {
      return { ...base, ...SECURITY_MATRIX_PROGRAMS[id] };
    }
    return base;
  });
}

export function resolveProgram(candidate: unknown): ProgramContract | undefined {
  if (typeof candidate !== "string") return undefined;
  const cleaned = candidate.toLowerCase().trim().replace(/^(the\s+|agent\s+)/, "");
  return getProgram(cleaned);
}

export function formatProgramsManifest(): string {
  return [
    "<matrix_programs>",
    "Available Matrix worker programs for delegate_tasks:",
    ...getAllPrograms().map((p) =>
      `- ${p.icon} ${p.id} (${p.role}): ${p.description}`
    ),
    "</matrix_programs>",
  ].join("\n");
}
