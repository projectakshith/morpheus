import { bindStealthEgress, type EgressProfile, type ProviderTransportSupport, type StealthEgressBinding } from "./stealthEgress.js";

export interface EgressPreflightReceipt {
  profileId: string;
  profileFingerprint: string;
  route: StealthEgressBinding["route"];
  dnsPolicy: StealthEgressBinding["dnsPolicy"];
  directFallback: false;
  checkedAt: string;
  expiresAt: string;
}

const MAX_TTL_MS = 3_600_000;

export function preflightEgress(input: {
  profile: EgressProfile;
  egress: ProviderTransportSupport;
  now?: number;
  ttlMs?: number;
}): EgressPreflightReceipt {
  const ttlMs = input.ttlMs ?? 30_000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
    throw new Error(`EGRESS_PROFILE_INVALID: preflight ttlMs must be a positive safe integer no greater than ${MAX_TTL_MS}.`);
  }
  const now = input.now ?? Date.now();
  if (!Number.isFinite(now)) throw new Error("EGRESS_PROFILE_INVALID: preflight time must be finite.");
  const binding = bindStealthEgress(input.profile, input.egress);
  return {
    profileId: binding.profileId,
    profileFingerprint: binding.profileFingerprint,
    route: binding.route,
    dnsPolicy: binding.dnsPolicy,
    directFallback: false,
    checkedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  };
}
