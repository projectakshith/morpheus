import { CapabilityCatalog, type CapabilityProvider, type ProviderReadiness } from "./capabilities.js";
import type { ExecutableProbe } from "./providerDiscovery.js";

export const RECON_PROVIDER_PROBES: readonly ExecutableProbe[] = [
  { providerId: "subfinder", executable: "subfinder", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
  { providerId: "dnsx", executable: "dnsx", versionArgs: ["-version"], versionPattern: /(?:current version:\s*|v)(\d+\.\d+\.\d+)/i },
  { providerId: "httpx", executable: "httpx", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
  { providerId: "katana", executable: "katana", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
  { providerId: "naabu", executable: "naabu", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
  { providerId: "nmap", executable: "nmap", versionArgs: ["--version"], versionPattern: /Nmap version\s+(\d+\.\d+(?:\.\d+)?)/i },
  { providerId: "ffuf", executable: "ffuf", versionArgs: ["-V"], versionPattern: /v?(\d+\.\d+\.\d+)/i },
  { providerId: "nuclei", executable: "nuclei", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
  { providerId: "uncover", executable: "uncover", versionArgs: ["-version"], versionPattern: /v(\d+\.\d+\.\d+)/i },
];

const PROVIDERS: ReadonlyArray<Omit<CapabilityProvider, "readiness">> = [
  { id: "subfinder", capability: "subdomains.passive", kind: "external", quality: { coverage: 94, accuracy: 92, control: 91, recovery: 88 }, features: ["passive", "jsonl", "source-attribution"] },
  { id: "dnsx", capability: "dns.resolve", kind: "external", quality: { coverage: 92, accuracy: 95, control: 94, recovery: 90 }, features: ["a", "aaaa", "cname", "mx", "ns", "txt", "soa", "caa", "srv", "jsonl"] },
  { id: "httpx", capability: "http.probe", kind: "external", quality: { coverage: 95, accuracy: 93, control: 94, recovery: 91 }, features: ["jsonl", "tls", "headers", "status", "technology", "redirects"] },
  { id: "katana", capability: "web.crawl", kind: "external", quality: { coverage: 93, accuracy: 89, control: 91, recovery: 87 }, features: ["javascript", "forms", "jsonl", "headless"] },
  { id: "naabu", capability: "network.ports", kind: "external", quality: { coverage: 94, accuracy: 90, control: 92, recovery: 86 }, features: ["connect", "syn", "jsonl", "rate-limit"] },
  { id: "nmap", capability: "network.services", kind: "external", quality: { coverage: 91, accuracy: 96, control: 94, recovery: 88 }, features: ["service-detection", "version-detection", "xml", "connect"] },
  { id: "ffuf", capability: "web.content-discovery", kind: "external", quality: { coverage: 93, accuracy: 88, control: 96, recovery: 89 }, features: ["wordlist", "filters", "json", "rate-limit"] },
  { id: "nuclei", capability: "vulnerabilities.scan", kind: "external", quality: { coverage: 96, accuracy: 86, control: 94, recovery: 90 }, features: ["templates", "jsonl", "severity", "rate-limit"] },
  { id: "uncover", capability: "internet.assets", kind: "service", quality: { coverage: 91, accuracy: 85, control: 87, recovery: 84 }, features: ["shodan", "censys", "fofa", "netlas", "json"] },
];

export function createReconProviderCatalog(readiness: Readonly<Record<string, ProviderReadiness>>): CapabilityCatalog {
  return new CapabilityCatalog(PROVIDERS.map(provider => ({
    ...provider,
    readiness: readiness[provider.id] ?? { state: "unavailable", reason: "provider not discovered" },
  })));
}
