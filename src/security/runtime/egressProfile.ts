import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  bindStealthEgress,
  type EgressDnsPolicy,
  type EgressProfile,
  type EgressRequirement,
  type EgressRoute,
  type ProviderTransportSupport,
} from "./stealthEgress.js";

/**
 * The engagement-scoped egress profile.
 *
 * One route per engagement, stored beside the engagement record. The schema is
 * closed and deliberately narrow:
 *
 *   - no `command`, `hook`, `preload`, or `env` field, so a profile can never
 *     smuggle in a mechanism this layer does not understand;
 *   - no inline credentials, only `credentialRef`;
 *   - no `directFallback`, because fail-closed is not a configuration choice.
 *
 * A malformed file raises EGRESS_PROFILE_INVALID rather than being read as
 * "no route". Silence would turn a broken configuration into unexpected direct
 * traffic, which is the one failure mode this layer exists to prevent.
 */

export const EGRESS_PROFILE_FILE = path.join(".morpheus", "egress.json");

const ROUTES: readonly EgressRoute[] = ["direct", "http-connect", "socks5h", "tor", "wireguard-netns"];
const DNS_POLICIES: readonly EgressDnsPolicy[] = ["system", "local", "remote-only", "namespace-only"];
const REQUIREMENTS: readonly EgressRequirement[] = ["direct-allowed", "proxy-required", "isolated-required"];

const FIELDS = new Set([
  "schemaVersion",
  "id",
  "route",
  "endpoint",
  "credentialRef",
  "dnsPolicy",
  "requirement",
]);

/**
 * The widest transport any provider could offer, used only to check that a
 * stored profile is internally consistent. Actual dispatch re-binds against the
 * specific provider's declared capability.
 */
const ANY_TRANSPORT: ProviderTransportSupport = {
  httpProxy: true,
  socks5RemoteDns: true,
  namespace: true,
  tcp: true,
  udp: true,
  rawSockets: true,
};

function invalid(message: string): Error {
  return new Error(`EGRESS_PROFILE_INVALID: ${message}`);
}

export function egressProfilePath(cwd: string = process.cwd()): string {
  return path.resolve(cwd, EGRESS_PROFILE_FILE);
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalid("the profile must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

/** Normalizes untrusted JSON into a profile, rejecting anything unexpected. */
export function parseEgressProfile(value: unknown): EgressProfile {
  const record = asRecord(value);

  for (const key of Object.keys(record)) {
    if (!FIELDS.has(key)) throw invalid(`unknown field ${key}.`);
  }

  if (record.schemaVersion !== 1) throw invalid("schemaVersion must be 1.");

  const route = record.route;
  if (typeof route !== "string" || !ROUTES.includes(route as EgressRoute)) {
    throw invalid(`route must be one of ${ROUTES.join(", ")}.`);
  }

  const dnsPolicy = record.dnsPolicy;
  if (typeof dnsPolicy !== "string" || !DNS_POLICIES.includes(dnsPolicy as EgressDnsPolicy)) {
    throw invalid(`dnsPolicy must be one of ${DNS_POLICIES.join(", ")}.`);
  }

  const requirement = record.requirement;
  if (typeof requirement !== "string" || !REQUIREMENTS.includes(requirement as EgressRequirement)) {
    throw invalid(`requirement must be one of ${REQUIREMENTS.join(", ")}.`);
  }

  const profile: EgressProfile = {
    schemaVersion: 1,
    id: String(record.id ?? ""),
    route: route as EgressRoute,
    dnsPolicy: dnsPolicy as EgressDnsPolicy,
    requirement: requirement as EgressRequirement,
    ...(record.endpoint === undefined ? {} : { endpoint: String(record.endpoint) }),
    ...(record.credentialRef === undefined ? {} : { credentialRef: String(record.credentialRef) }),
  };

  // Binding validates the field shapes, endpoint hygiene and the
  // route/DNS/requirement combinations in one place, so a stored profile can
  // never be internally inconsistent in a way dispatch would have to discover.
  bindStealthEgress(profile, ANY_TRANSPORT);
  return profile;
}

/**
 * Loads the engagement route.
 *
 * Returns null only when no profile file exists. Every other failure throws:
 * an unreadable or invalid route is a configuration error the operator must see.
 */
export async function loadEgressProfile(cwd: string = process.cwd()): Promise<EgressProfile | null> {
  let raw: string;
  try {
    raw = await fs.readFile(egressProfilePath(cwd), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw invalid(`the profile could not be read: ${(error as Error).message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid("the profile is not valid JSON.");
  }
  return parseEgressProfile(parsed);
}

/** Writes the route atomically with owner-only permissions. */
export async function saveEgressProfile(profile: EgressProfile, cwd: string = process.cwd()): Promise<string> {
  // Validate before writing, so an inconsistent profile is never persisted.
  const validated = parseEgressProfile(profile);

  const filePath = egressProfilePath(cwd);
  const directory = path.dirname(filePath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });

  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(validated, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await fs.rename(tempPath, filePath);
  return filePath;
}

/** Removes the route, returning the engagement to no bound profile. */
export async function clearEgressProfile(cwd: string = process.cwd()): Promise<void> {
  try {
    await fs.unlink(egressProfilePath(cwd));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}
