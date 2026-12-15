import type { ProviderDriver } from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import { RECON_DRIVERS, RECON_TOOL_REQUIREMENTS } from "./reconDrivers.js";
import { ANDROID_DRIVERS, ANDROID_TOOL_REQUIREMENTS } from "./androidDrivers.js";
import { SOURCE_DRIVERS, SOURCE_TOOL_REQUIREMENTS } from "./sourceDrivers.js";
import { SUPPLYCHAIN_DRIVERS, SUPPLYCHAIN_TOOL_REQUIREMENTS } from "./supplyChainDrivers.js";
import { APPSEC_DRIVERS, APPSEC_TOOL_REQUIREMENTS } from "./appsecDrivers.js";
import { TLSAPI_DRIVERS, TLSAPI_TOOL_REQUIREMENTS } from "./tlsApiDrivers.js";
import { NATIVE_DRIVERS, NATIVE_TOOL_REQUIREMENTS } from "./nativeVerify.js";
import { dnsVerifyDriver, DNS_VERIFY_REQUIREMENT } from "./nativeDnsVerify.js";
import { jwtVerifyDriver, JWT_VERIFY_REQUIREMENT } from "./nativeJwt.js";
import { jsMiningDriver, JS_MINING_REQUIREMENT } from "./nativeJsMining.js";
import { graphqlProbeDriver, GRAPHQL_PROBE_REQUIREMENT } from "./nativeGraphql.js";
import { artifactHuntDriver, ARTIFACT_HUNT_REQUIREMENT } from "./nativeArtifactHunt.js";
import { paramMiningDriver, PARAM_MINING_REQUIREMENT } from "./nativeParamMining.js";
import { PASSIVE_OSINT_DRIVERS, PASSIVE_OSINT_REQUIREMENTS } from "./nativePassiveOsint.js";
import { injectionProbeDriver, INJECTION_PROBE_REQUIREMENT } from "./nativeInjectionProbe.js";
import { jwtAttackDriver, JWT_ATTACK_REQUIREMENT } from "./nativeJwtAttack.js";
import { specImportDriver, SPEC_IMPORT_REQUIREMENT } from "./nativeSpecImport.js";
import { oobCallbackDriver, OOB_CALLBACK_REQUIREMENT } from "./nativeOobCallback.js";
import { websocketProbeDriver, WEBSOCKET_PROBE_REQUIREMENT } from "./nativeWebsocketProbe.js";
import { trafficRecorderDriver, TRAFFIC_RECORD_REQUIREMENT } from "./nativeTrafficRecorder.js";
import { ssrfProbeDriver, SSRF_PROBE_REQUIREMENT } from "./nativeSsrfProbe.js";
import { sessionMatrixDriver, SESSION_MATRIX_REQUIREMENT } from "./nativeSessionMatrix.js";
import { BROWSER_DRIVERS, BROWSER_TOOL_REQUIREMENTS } from "./browserDrivers.js";

/**
 * The single place a capability resolves to a driver and a tool requirement.
 *
 * Adding a provider family means registering it here once; authorization,
 * budgeting, execution, artifact persistence, and coverage are already generic
 * and must not be re-implemented per family.
 */

export interface RegisteredDriver {
  driver: ProviderDriver;
  requirement: ToolRequirement;
  /** Provider family, used only for reporting and diagnostics. */
  family: "recon" | "android" | "source" | "supplychain" | "appsec" | "tlsapi" | "native" | "browser" | "other";
}

const POSITIVE_KINDS: Readonly<Record<string, readonly string[]>> = {
  // A negative DNS status (NXDOMAIN/SERVFAIL) is not a resolution.
  "dns.resolve": ["dns_a", "dns_aaaa", "dns_cname", "dns_mx", "dns_ns", "dns_txt", "dns_soa", "dns_caa", "dns_srv"],
};

/** Observation kinds that prove a target produced a positive answer. */
export function positiveKindsFor(capability: string): readonly string[] | undefined {
  return POSITIVE_KINDS[capability];
}

function synthesizeRequirement(driver: ProviderDriver): ToolRequirement {
  return {
    tool: driver.id,
    executables: [driver.executable],
    versionArgs: ["-version"],
    description: `${driver.displayName} provider`,
  };
}

const registry: RegisteredDriver[] = [
  ...RECON_DRIVERS.map(driver => ({
    driver: driver as ProviderDriver,
    requirement: RECON_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver as ProviderDriver),
    family: "recon" as const,
  })),
  ...ANDROID_DRIVERS.map(driver => ({
    driver,
    requirement: ANDROID_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "android" as const,
  })),
  ...SOURCE_DRIVERS.map(driver => ({
    driver,
    requirement: SOURCE_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "source" as const,
  })),
  ...SUPPLYCHAIN_DRIVERS.map(driver => ({
    driver,
    requirement: SUPPLYCHAIN_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "supplychain" as const,
  })),
  ...APPSEC_DRIVERS.map(driver => ({
    driver,
    requirement: APPSEC_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "appsec" as const,
  })),
  ...TLSAPI_DRIVERS.map(driver => ({
    driver,
    requirement: TLSAPI_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "tlsapi" as const,
  })),
  ...NATIVE_DRIVERS.map(driver => ({
    driver,
    requirement: NATIVE_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "native" as const,
  })),
  { driver: dnsVerifyDriver, requirement: DNS_VERIFY_REQUIREMENT, family: "native" as const },
  { driver: jwtVerifyDriver, requirement: JWT_VERIFY_REQUIREMENT, family: "native" as const },
  { driver: jsMiningDriver, requirement: JS_MINING_REQUIREMENT, family: "native" as const },
  { driver: graphqlProbeDriver, requirement: GRAPHQL_PROBE_REQUIREMENT, family: "native" as const },
  { driver: artifactHuntDriver, requirement: ARTIFACT_HUNT_REQUIREMENT, family: "native" as const },
  { driver: paramMiningDriver, requirement: PARAM_MINING_REQUIREMENT, family: "native" as const },
  { driver: injectionProbeDriver, requirement: INJECTION_PROBE_REQUIREMENT, family: "native" as const },
  { driver: jwtAttackDriver, requirement: JWT_ATTACK_REQUIREMENT, family: "native" as const },
  { driver: specImportDriver, requirement: SPEC_IMPORT_REQUIREMENT, family: "native" as const },
  { driver: oobCallbackDriver, requirement: OOB_CALLBACK_REQUIREMENT, family: "native" as const },
  { driver: websocketProbeDriver, requirement: WEBSOCKET_PROBE_REQUIREMENT, family: "native" as const },
  { driver: trafficRecorderDriver, requirement: TRAFFIC_RECORD_REQUIREMENT, family: "native" as const },
  { driver: ssrfProbeDriver, requirement: SSRF_PROBE_REQUIREMENT, family: "native" as const },
  { driver: sessionMatrixDriver, requirement: SESSION_MATRIX_REQUIREMENT, family: "native" as const },
  ...BROWSER_DRIVERS.map(driver => ({
    driver,
    requirement: BROWSER_TOOL_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "browser" as const,
  })),
  ...PASSIVE_OSINT_DRIVERS.map(driver => ({
    driver,
    requirement: PASSIVE_OSINT_REQUIREMENTS[driver.id] ?? synthesizeRequirement(driver),
    family: "native" as const,
  })),
];

const byCapability = new Map<string, RegisteredDriver[]>();
for (const entry of registry) {
  const existing = byCapability.get(entry.driver.capability) ?? [];
  existing.push(entry);
  byCapability.set(entry.driver.capability, existing);
}

/** Every registered capability, in stable order. */
export function registeredCapabilities(): string[] {
  return [...byCapability.keys()].sort();
}

export function registeredDrivers(): readonly RegisteredDriver[] {
  return registry;
}

/**
 * Resolves a capability to a driver. When a capability has more than one
 * provider the explicit providerId wins; otherwise the first registered
 * provider is used, which keeps selection deterministic.
 */
export function resolveDriver(capability: string, providerId?: string): RegisteredDriver | undefined {
  const candidates = byCapability.get(capability);
  if (!candidates?.length) return undefined;
  if (!providerId) return candidates[0];
  return candidates.find(entry => entry.driver.id === providerId);
}

/** Lists the capabilities a family provides. */
export function capabilitiesFor(family: RegisteredDriver["family"]): string[] {
  return registry.filter(entry => entry.family === family).map(entry => entry.driver.capability).sort();
}
