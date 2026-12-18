import { canonicalHash } from "./contracts.js";

export type EgressRoute = "direct" | "http-connect" | "socks5h" | "tor" | "wireguard-netns";
export type EgressDnsPolicy = "system" | "local" | "remote-only" | "namespace-only";
export type EgressRequirement = "direct-allowed" | "proxy-required" | "isolated-required";

export interface EgressProfile {
  schemaVersion: 1;
  id: string;
  route: EgressRoute;
  endpoint?: string;
  credentialRef?: string;
  dnsPolicy: EgressDnsPolicy;
  requirement: EgressRequirement;
}

export interface ProviderTransportSupport {
  httpProxy: boolean;
  socks5RemoteDns: boolean;
  namespace: boolean;
  tcp: boolean;
  udp: boolean;
  rawSockets: boolean;
}

export interface StealthEgressBinding {
  profileId: string;
  profileFingerprint: string;
  route: EgressRoute;
  dnsPolicy: EgressDnsPolicy;
  directFallback: false;
  proxyUrl?: string;
  credentialRef?: string;
}

const PROXY_ENVIRONMENT = new Set([
  "http_proxy", "https_proxy", "all_proxy", "no_proxy",
]);

function profileError(code: string, message: string): never {
  throw new Error(`${code}: ${message}`);
}

function validateCommon(profile: EgressProfile): void {
  if (profile.schemaVersion !== 1) profileError("EGRESS_PROFILE_INVALID", "schemaVersion must be 1.");
  if (!profile.id.trim()) profileError("EGRESS_PROFILE_INVALID", "id must be a non-empty string.");
  if (profile.id.includes("\0") || /[\r\n]/.test(profile.id)) profileError("EGRESS_PROFILE_INVALID", "id must be a NUL-free single-line string.");
  if (profile.credentialRef !== undefined && (!profile.credentialRef.trim() || profile.credentialRef.includes("\0") || /[\r\n]/.test(profile.credentialRef))) {
    profileError("EGRESS_PROFILE_INVALID", "credentialRef must be a non-empty NUL-free single-line string.");
  }
}

function parseEndpoint(profile: EgressProfile, protocols: readonly string[]): URL {
  if (!profile.endpoint) profileError("EGRESS_PROFILE_INVALID", `${profile.route} profiles require an endpoint.`);
  let endpoint: URL;
  try {
    endpoint = new URL(profile.endpoint);
  } catch {
    profileError("EGRESS_PROFILE_INVALID", "endpoint must be an absolute URL.");
  }
  if (!protocols.includes(endpoint.protocol)) {
    profileError("EGRESS_PROFILE_INVALID", `${profile.route} endpoint uses an unsupported protocol.`);
  }
  if (!endpoint.hostname || !endpoint.port) profileError("EGRESS_PROFILE_INVALID", "endpoint must include a host and port.");
  if (endpoint.username || endpoint.password) {
    profileError("EGRESS_PROFILE_INVALID", "endpoint credentials must use an opaque credential reference.");
  }
  if ((endpoint.pathname !== "" && endpoint.pathname !== "/") || endpoint.search || endpoint.hash) {
    profileError("EGRESS_PROFILE_INVALID", "endpoint must not include a path, query, or fragment.");
  }
  return endpoint;
}

/** Removes ambient proxy configuration so only the hash-bound profile can select a route. */
export function sanitizeProxyEnvironment(environment: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !PROXY_ENVIRONMENT.has(name.toLowerCase())) sanitized[name] = value;
  }
  return sanitized;
}

/** Validates and binds one explicit egress profile. Unsupported routes fail closed. */
export function bindStealthEgress(profile: EgressProfile, support: ProviderTransportSupport): StealthEgressBinding {
  validateCommon(profile);

  let proxyUrl: string | undefined;
  switch (profile.route) {
    case "direct":
      if (profile.requirement !== "direct-allowed") profileError("EGRESS_UNSUPPORTED", "a required proxy or isolated route cannot bind to direct egress.");
      if (profile.endpoint) profileError("EGRESS_PROFILE_INVALID", "direct profiles must not define an endpoint.");
      if (profile.dnsPolicy !== "system") profileError("EGRESS_PROFILE_INVALID", "direct profiles require the system DNS policy.");
      break;
    case "http-connect":
      if (!support.httpProxy) profileError("EGRESS_UNSUPPORTED", "provider does not support HTTP CONNECT routing.");
      if (profile.dnsPolicy === "local") profileError("EGRESS_LEAK_DETECTED", "proxy-required profiles must not use local DNS.");
      proxyUrl = parseEndpoint(profile, ["http:", "https:"]).toString();
      break;
    case "socks5h":
    case "tor":
      if (!support.socks5RemoteDns) profileError("EGRESS_UNSUPPORTED", "provider does not support remote-DNS SOCKS routing.");
      if (profile.dnsPolicy !== "remote-only") profileError("EGRESS_LEAK_DETECTED", "proxy-required profiles must not use local DNS.");
      proxyUrl = parseEndpoint(profile, ["socks5h:"]).toString();
      break;
    case "wireguard-netns":
      if (!support.namespace) profileError("EGRESS_UNSUPPORTED", "provider does not support namespace-contained routing.");
      if (profile.requirement !== "isolated-required") profileError("EGRESS_PROFILE_INVALID", "wireguard-netns profiles require isolated-required routing.");
      if (profile.dnsPolicy !== "namespace-only") profileError("EGRESS_LEAK_DETECTED", "namespace profiles require namespace-only DNS.");
      if (profile.endpoint) profileError("EGRESS_PROFILE_INVALID", "wireguard-netns profiles must not define a proxy endpoint.");
      break;
  }

  return {
    profileId: profile.id,
    profileFingerprint: canonicalHash(profile),
    route: profile.route,
    dnsPolicy: profile.dnsPolicy,
    directFallback: false,
    ...(proxyUrl ? { proxyUrl } : {}),
    ...(profile.credentialRef ? { credentialRef: profile.credentialRef } : {}),
  };
}
