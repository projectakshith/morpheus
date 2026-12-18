export type CapabilityProviderKind = "native" | "external" | "service" | "composite";
export type ProviderReadinessState = "validated" | "available" | "unavailable";

export interface CapabilityQuality {
  coverage: number;
  accuracy: number;
  control: number;
  recovery: number;
}

export interface ProviderReadiness {
  state: ProviderReadinessState;
  version?: string;
  reason?: string;
}

export interface CapabilityProvider {
  id: string;
  capability: string;
  kind: CapabilityProviderKind;
  quality: CapabilityQuality;
  features: readonly string[];
  readiness: ProviderReadiness;
}

export interface CapabilityRequest {
  capability: string;
  requiredFeatures?: readonly string[];
}

export interface ProviderRejection {
  providerId: string;
  reason: string;
}

export interface CapabilitySelection {
  provider: CapabilityProvider;
  rejected: ProviderRejection[];
}

const QUALITY_DIMENSIONS: ReadonlyArray<keyof CapabilityQuality> = [
  "coverage",
  "accuracy",
  "control",
  "recovery",
];

function cleanIdentifier(value: string, label: string): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) throw new Error(`${label} must not be empty.`);
  return normalized;
}

function validateProvider(provider: CapabilityProvider): CapabilityProvider {
  const id = cleanIdentifier(provider.id, "Provider id");
  const capability = cleanIdentifier(provider.capability, `Capability for ${id}`);
  for (const dimension of QUALITY_DIMENSIONS) {
    const score = provider.quality[dimension];
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error(`${id} quality.${dimension} must be between 0 and 100.`);
    }
  }
  return {
    ...provider,
    id,
    capability,
    features: [...new Set(provider.features.map(feature => cleanIdentifier(feature, `Feature for ${id}`)))].sort(),
    readiness: { ...provider.readiness },
    quality: { ...provider.quality },
  };
}

function providerScore(provider: CapabilityProvider): number {
  const readinessWeight = provider.readiness.state === "validated" ? 10_000 : 0;
  const quality = QUALITY_DIMENSIONS.reduce((total, dimension) => total + provider.quality[dimension], 0);
  return readinessWeight + quality;
}

function rejectionReason(provider: CapabilityProvider, requiredFeatures: readonly string[]): string | null {
  if (provider.readiness.state === "unavailable") {
    return `provider unavailable${provider.readiness.reason ? `: ${provider.readiness.reason}` : ""}`;
  }
  const features = new Set(provider.features);
  const missing = requiredFeatures.filter(feature => !features.has(feature));
  return missing.length ? `missing features: ${missing.join(", ")}` : null;
}

/**
 * Immutable registry that resolves an operation-level capability to the best
 * currently usable provider. It contains no subprocess or authorization logic;
 * those remain separate execution and policy boundaries.
 */
export class CapabilityCatalog {
  readonly #providers: readonly CapabilityProvider[];

  constructor(providers: readonly CapabilityProvider[]) {
    const seen = new Set<string>();
    this.#providers = providers.map(raw => {
      const provider = validateProvider(raw);
      if (seen.has(provider.id)) throw new Error(`Duplicate capability provider: ${provider.id}`);
      seen.add(provider.id);
      return provider;
    });
  }

  list(capability?: string): readonly CapabilityProvider[] {
    return this.#providers
      .filter(provider => !capability || provider.capability === capability)
      .map(provider => ({
        ...provider,
        quality: { ...provider.quality },
        features: [...provider.features],
        readiness: { ...provider.readiness },
      }));
  }

  select(request: CapabilityRequest): CapabilitySelection {
    const capability = cleanIdentifier(request.capability, "Capability");
    const requiredFeatures = [...new Set((request.requiredFeatures ?? []).map(feature => cleanIdentifier(feature, "Required feature")))].sort();
    const candidates = this.#providers.filter(provider => provider.capability === capability);
    const rejected: ProviderRejection[] = [];
    const eligible: CapabilityProvider[] = [];

    for (const provider of candidates) {
      const reason = rejectionReason(provider, requiredFeatures);
      if (reason) rejected.push({ providerId: provider.id, reason });
      else eligible.push(provider);
    }

    eligible.sort((left, right) => providerScore(right) - providerScore(left) || left.id.localeCompare(right.id));
    const provider = eligible[0];
    if (!provider) {
      const details = rejected.length
        ? rejected.map(item => `${item.providerId}: ${item.reason}`).join("; ")
        : "no providers registered";
      throw new Error(`No ready provider satisfies ${capability}: ${details}`);
    }
    return { provider, rejected };
  }
}
