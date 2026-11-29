import dns from "node:dns/promises";
import { checkTarget } from "../../core/engagement";
import { observation } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * Native DNS verification.
 *
 * Two facts a passive source cannot establish:
 *
 *   1. A reported hostname may not resolve at all — the passive record is stale
 *      or was never real.
 *   2. A hostname that resolves may not have been created individually. If the
 *      parent serves a wildcard record, every label under it resolves, so
 *      "app.example.edu resolves" proves nothing on its own.
 *
 * So verification looks up each name AND probes a label that cannot plausibly
 * exist under the same parent. A name resolving to the wildcard's addresses is
 * reported as wildcard-derived rather than as a confirmed record.
 *
 * The resolver is injectable so verdicts are deterministic in tests and so the
 * executor's own resolver (and its guards) can be reused.
 */

/** A label that should never exist; used to detect a wildcard parent. */
export const WILDCARD_PROBE_LABEL = "morpheus-wildcard-probe";

/** Resolves a hostname, or throws a NodeJS-style ErrnoException. */
export type DnsResolver = (host: string) => Promise<string[]>;

export type DnsVerdict =
  | "resolves"
  | "does-not-resolve"
  | "wildcard-derived"
  | "changed"
  | "unresolved";

export interface DnsFinding {
  name: string;
  verdict: DnsVerdict;
  resolves: boolean;
  addresses: string[];
  wildcardSuspected: boolean;
  wildcardAddresses: string[];
  addressMatchesWildcard: boolean;
  previousAddresses?: string[];
  reason?: string;
}

export interface DnsVerifyResult {
  findings: DnsFinding[];
  /** Parent domains whose wildcard probe actually resolved. */
  wildcardParents: string[];
}

/** The parent domain of a name: everything after the first label. */
function parentOf(name: string): string | null {
  const labels = name.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  return labels.slice(1).join(".");
}

function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "";
}

/** True when the resolver positively said "this name does not exist". */
function isNonexistent(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOTFOUND" || code === "ENODATA" || code === "EAI_NONAME";
}

function sameAddressSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

const defaultResolver: DnsResolver = async host => {
  const records = await dns.lookup(host, { all: true, verbatim: true });
  return records.map(record => record.address);
};

/**
 * Verifies a set of hostnames, probing each distinct parent domain once for a
 * wildcard record.
 */
export async function verifyDnsNames(
  names: readonly string[],
  resolve: DnsResolver = defaultResolver,
  previous?: Readonly<Record<string, readonly string[]>>,
): Promise<DnsVerifyResult> {
  const findings: DnsFinding[] = [];
  const wildcardByParent = new Map<string, string[]>();
  const wildcardParents: string[] = [];

  for (const raw of names) {
    const name = String(raw ?? "").trim().toLowerCase().replace(/\.$/, "");
    if (!name) continue;

    const parent = parentOf(name);
    // One wildcard probe per parent domain, not per name.
    if (parent && !wildcardByParent.has(parent)) {
      let probe: string[] = [];
      try {
        probe = await resolve(`${WILDCARD_PROBE_LABEL}.${parent}`);
      } catch {
        // No wildcard (the expected case), or the probe itself failed. Either
        // way nothing is asserted about the parent.
        probe = [];
      }
      wildcardByParent.set(parent, probe);
      if (probe.length) wildcardParents.push(parent);
    }

    const wildcardAddresses = parent ? wildcardByParent.get(parent) ?? [] : [];
    const wildcardSuspected = wildcardAddresses.length > 0;

    let addresses: string[];
    try {
      addresses = await resolve(name);
    } catch (error) {
      if (isNonexistent(error)) {
        findings.push({
          name,
          verdict: "does-not-resolve",
          resolves: false,
          addresses: [],
          wildcardSuspected,
          wildcardAddresses,
          addressMatchesWildcard: false,
        });
      } else {
        // A SERVFAIL or timeout says nothing about existence.
        findings.push({
          name,
          verdict: "unresolved",
          resolves: false,
          addresses: [],
          wildcardSuspected,
          wildcardAddresses,
          addressMatchesWildcard: false,
          reason: errorCode(error) || (error instanceof Error ? error.message : String(error)),
        });
      }
      continue;
    }

    const addressMatchesWildcard = wildcardSuspected
      && addresses.some(address => wildcardAddresses.includes(address));
    const prior = previous?.[name];

    if (prior && !sameAddressSet(prior, addresses)) {
      findings.push({
        name,
        verdict: "changed",
        resolves: true,
        addresses,
        wildcardSuspected,
        wildcardAddresses,
        addressMatchesWildcard,
        previousAddresses: [...prior],
      });
      continue;
    }

    findings.push({
      name,
      verdict: addressMatchesWildcard ? "wildcard-derived" : "resolves",
      resolves: true,
      addresses,
      wildcardSuspected,
      wildcardAddresses,
      addressMatchesWildcard,
    });
  }

  return { findings, wildcardParents };
}

const NAMES_SCHEMA = {
  type: "array",
  items: { type: "string", minLength: 1, maxLength: 253 },
  minItems: 1,
  maxItems: 256,
  uniqueItems: true,
} as const;

function nameList(args: Record<string, unknown>): string[] {
  const value = args.names;
  if (!Array.isArray(value) || !value.length) throw new Error("names must contain at least one hostname.");
  if (value.length > 256) throw new Error("names accepts at most 256 hostnames.");
  return [...new Set(value.map(item => String(item).trim().toLowerCase()).filter(Boolean))];
}

function requestCount(names: readonly string[]): number {
  const parents = new Set(names.map(parentOf).filter((parent): parent is string => parent !== null));
  // The lower bound preserves the existing budget contract for a single
  // hostname while the normal case matches the actual name + distinct-parent
  // resolver calls performed by verifyDnsNames.
  return Math.max(2, names.length + parents.size);
}

function previousMap(args: Record<string, unknown>): Record<string, string[]> | undefined {
  const value = args.previous;
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("previous must be an object mapping a hostname to an array of addresses.");
  }
  const out: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(entry)) throw new Error(`previous.${key} must be an array of addresses.`);
    out[String(key).toLowerCase()] = entry.map(item => String(item));
  }
  return out;
}

export const dnsVerifyDriver: ProviderDriver = {
  id: "native-dns-verify",
  capability: "dns.verify",
  // In-process: there is no binary to resolve.
  executable: "",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "native DNS verifier",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      names: NAMES_SCHEMA,
      previous: {
        type: "object",
        description: "Optional prior observation, mapping a hostname to the addresses seen earlier.",
      },
    },
    required: ["names"],
  },
  requestCeiling(args) {
    return requestCount(nameList(args));
  },
  build(args): ProviderInvocation {
    const names = nameList(args);
    // Validate any supplied prior observation before the run, not mid-flight.
    previousMap(args);
    return {
      argv: [],
      targets: names,
      requests: requestCount(names),
      notes: [
        "each name is looked up and its parent is probed once for a wildcard record",
        "a wildcard-derived result means the name was not shown to be individually created",
      ],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, engagement, resolveHost }): Promise<ProviderParseResult> {
      const names = nameList(args);
      const previous = previousMap(args);

      // Names are authorized before any lookup, exactly like a network target.
      const authorized: string[] = [];
      for (const name of names) {
        const decision = checkTarget(engagement, name, "GET");
        if (!decision.allowed) {
          throw new Error(`Scope denied for ${name}: ${decision.reason ?? "out of scope"}`);
        }
        authorized.push(name);
      }

      const { findings, wildcardParents } = await verifyDnsNames(
        authorized,
        resolveHost ?? defaultResolver,
        previous,
      );

      const observations: NormalizedObservation[] = findings.map((finding, index) =>
        observation("dns_verification", finding.name, {
          verdict: finding.verdict,
          resolves: finding.resolves,
          addresses: finding.addresses,
          wildcardSuspected: finding.wildcardSuspected,
          wildcardAddresses: finding.wildcardAddresses,
          addressMatchesWildcard: finding.addressMatchesWildcard,
          ...(finding.previousAddresses ? { previousAddresses: finding.previousAddresses } : {}),
          ...(finding.reason ? { reason: finding.reason } : {}),
        }, index));

      const counts = findings.reduce<Record<string, number>>((totals, finding) => {
        totals[finding.verdict] = (totals[finding.verdict] ?? 0) + 1;
        return totals;
      }, {});
      observations.push(observation("dns_verification_summary", "workspace", {
        names: findings.length,
        byVerdict: counts,
        wildcardParents,
        scanner: "native-dns-verify",
      }, -1, "DERIVED"));

      const notes: string[] = [];
      if (wildcardParents.length) {
        notes.push(`wildcard record detected under: ${wildcardParents.join(", ")}; names resolving only via it are not individually confirmed`);
      }
      const unresolved = counts.unresolved ?? 0;
      if (unresolved) notes.push(`${unresolved} name(s) could not be resolved definitively and remain unverified`);

      return { observations, malformed: 0, notes };
    },
  },
};

export const DNS_VERIFY_REQUIREMENT: ToolRequirement = {
  tool: "native-dns-verify",
  executables: [],
  versionArgs: [],
  description: "In-process DNS verification; ships with the harness",
};
