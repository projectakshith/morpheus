import type { ToolParameterSchema } from "../../core/types";
import type { SecurityEffect } from "../runtime/contracts";
import { salvageJsonLines } from "../runtime/jsonl";
import { observation } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import type { ProviderEgressSupport } from "../runtime/egressDispatch";

export type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderInvocation,
  ProviderParseResult,
};

/**
 * A recon driver is a provider driver plus the tool requirement the bridge
 * needs to locate, validate, and plan the installation of its binary.
 */
export interface ReconDriver extends Omit<ProviderDriver, "build"> {
  build(args: Record<string, unknown>, context: DriverBuildContext): ProviderInvocation;
}

/**
 * Install metadata for every recon provider, in one place. The bridge uses it
 * to locate the binary, validate its version, and plan an install when absent.
 */
export const RECON_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  subfinder: {
    tool: "subfinder",
    executables: ["subfinder"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "subfinder", go: "github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest" },
    description: "ProjectDiscovery passive subdomain enumeration",
    estimatedBytes: 32_000_000,
    manual: {
      darwin: "brew install subfinder, or go install github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest",
      linux: "go install github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest, or download the release binary for your architecture",
    },
  },
  dnsx: {
    tool: "dnsx",
    executables: ["dnsx"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "dnsx", go: "github.com/projectdiscovery/dnsx/cmd/dnsx@latest" },
    description: "ProjectDiscovery DNS resolution and record extraction",
    estimatedBytes: 30_000_000,
  },
  httpx: {
    tool: "httpx",
    executables: ["httpx"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "httpx", go: "github.com/projectdiscovery/httpx/cmd/httpx@latest" },
    description: "ProjectDiscovery HTTP probing (distinct from the Python httpx CLI of the same name)",
    estimatedBytes: 40_000_000,
  },
  katana: {
    tool: "katana",
    executables: ["katana"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "katana", go: "github.com/projectdiscovery/katana/cmd/katana@latest" },
    description: "ProjectDiscovery web crawler",
    estimatedBytes: 35_000_000,
  },
  nmap: {
    tool: "nmap",
    executables: ["nmap"],
    versionArgs: ["--version"],
    versionPattern: /Nmap version\s+(\d+\.\d+(?:\.\d+)?)/i,
    packages: { brew: "nmap", apt: "nmap", dnf: "nmap", pacman: "nmap" },
    description: "Nmap service and version validation",
    estimatedBytes: 25_000_000,
    manual: {
      darwin: "brew install nmap",
      linux: "Install the nmap package using the host distribution package manager",
    },
  },
  naabu: {
    tool: "naabu",
    executables: ["naabu"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "naabu", go: "github.com/projectdiscovery/naabu/v2/cmd/naabu@latest" },
    description: "ProjectDiscovery port scanner",
    estimatedBytes: 30_000_000,
  },
  ffuf: {
    tool: "ffuf",
    executables: ["ffuf"],
    versionArgs: ["-V"],
    versionPattern: /ffuf\s+version:\s*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "ffuf", go: "github.com/ffuf/ffuf/v2@latest" },
    description: "Content and parameter discovery fuzzer",
    estimatedBytes: 15_000_000,
  },
  nuclei: {
    tool: "nuclei",
    executables: ["nuclei"],
    versionArgs: ["-version"],
    versionPattern: /(?:engine version|current version)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "nuclei", go: "github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest" },
    description: "Template-driven vulnerability scanner",
    estimatedBytes: 60_000_000,
  },
  uncover: {
    tool: "uncover",
    executables: ["uncover"],
    versionArgs: ["-version"],
    versionPattern: /(?:current version|projectdiscovery)[^0-9\n]*v?(\d+\.\d+\.\d+)/i,
    packages: { brew: "uncover", go: "github.com/projectdiscovery/uncover/cmd/uncover@latest" },
    description: "Third-party asset search across Shodan, Censys, FOFA and peers",
    estimatedBytes: 25_000_000,
  },
};

/** Resolves the install requirement for a driver, or synthesizes a minimal one. */
export function toolRequirementFor(driver: { id: string; executable: string }): ToolRequirement {
  return RECON_TOOL_REQUIREMENTS[driver.id] ?? {
    tool: driver.id,
    executables: [driver.executable],
    versionArgs: ["-version"],
    description: `${driver.id} provider`,
  };
}

const HOST = { type: "string", format: "hostname", maxLength: 253 } as const;
const HOST_REF = { type: "string", minLength: 1, maxLength: 253 } as const;

function asStringArray(value: unknown, label: string, limit: number): string[] {
  const values = Array.isArray(value) ? value : [];
  const cleaned = values.map(item => String(item).trim()).filter(Boolean);
  if (cleaned.length > limit) throw new Error(`${label} accepts at most ${limit} entries.`);
  return [...new Set(cleaned)];
}

/**
 * Transport declarations, each taken from that tool's own captured `-h`
 * output and verified against loopback traffic.
 *
 * A proxy is a TCP tunnel, so none of these providers can carry UDP, raw
 * sockets, or a namespace-bound route. Declaring that here is what makes a
 * proxy-required profile fail closed instead of silently going direct.
 */
const URL_PROXY = { form: "url" } as const;

function urlProxy(flag: string, remoteDns: boolean): ProviderEgressSupport {
  return {
    httpProxy: true,
    socks5RemoteDns: true,
    namespace: false,
    tcp: true,
    udp: false,
    rawSockets: false,
    remoteDns,
    proxyArgument: { flag, form: URL_PROXY.form },
  };
}


function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
  if (typeof value === "string" && value) return [value];
  return [];
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.map(Number).filter(Number.isFinite) : [];
}

const DNS_RECORD_FIELDS = ["a", "aaaa", "cname", "mx", "ns", "txt", "soa", "caa", "srv"] as const;
export type DnsRecordType = (typeof DNS_RECORD_FIELDS)[number];

export const dnsxDriver: ReconDriver = {
  id: "dnsx",
  capability: "dns.resolve",
  executable: "dnsx",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "dnsx",
  // Captured: dnsx tunnelled its queries through the proxy to 1.0.0.1:53 and
  // 8.8.8.8:53, so no name was resolved locally. The resolver of record is
  // third-party, which the operator sees rather than gets told otherwise.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      names: { type: "array", items: HOST, minItems: 1, maxItems: 256, uniqueItems: true },
      recordTypes: {
        type: "array",
        items: { type: "string", enum: [...DNS_RECORD_FIELDS] },
        minItems: 1,
        maxItems: DNS_RECORD_FIELDS.length,
        uniqueItems: true,
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
      concurrency: { type: "integer", minimum: 1, maximum: 50 },
    },
    required: ["names"],
  },
  requestCeiling(args) {
    const names = asStringArray(args.names, "names", 256).length;
    const types = Array.isArray(args.recordTypes) ? args.recordTypes.length : 3;
    return Math.max(1, names * Math.max(1, types));
  },
  build(args, context) {
    const names = asStringArray(args.names, "names", 256);
    if (!names.length) throw new Error("names must contain at least one hostname.");
    const requested = asStringArray(args.recordTypes, "recordTypes", DNS_RECORD_FIELDS.length) as DnsRecordType[];
    const recordTypes = (requested.length ? requested : ["a", "aaaa", "cname"]).filter(
      (value): value is DnsRecordType => (DNS_RECORD_FIELDS as readonly string[]).includes(value),
    );
    if (!recordTypes.length) throw new Error("recordTypes must contain a supported DNS record type.");
    const timeoutMs = Number(args.timeoutMs ?? 30_000);
    const argv = ["-json", "-silent", "-resp", "-timeout", String(Math.max(1, Math.round(timeoutMs / 1000)))];
    for (const type of recordTypes) argv.push(`-${type}`);
    const notes: string[] = [];
    if (asStringArray(args.names, "names", 256).length > 64) notes.push("large name set resolved in one invocation");
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, stdin: `${names.join("\n")}\n`, targets: names, requests: names.length * recordTypes.length, notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const host = String(raw.host ?? "").toLowerCase();
      if (!host) return;
      const status = typeof raw.status_code === "string" ? raw.status_code : undefined;
      const addresses = strings(raw.a);
      const v6 = strings(raw.aaaa);
      const cname = strings(raw.cname);
      if (addresses.length) observations.push(observation("dns_a", host, { addresses }, index));
      if (v6.length) observations.push(observation("dns_aaaa", host, { addresses: v6 }, index));
      if (cname.length) observations.push(observation("dns_cname", host, { targets: cname }, index));
      for (const kind of DNS_RECORD_FIELDS) {
        if (kind === "a" || kind === "aaaa" || kind === "cname") continue;
        const values = strings(raw[kind]);
        if (values.length) observations.push(observation(`dns_${kind}`, host, { values }, index));
      }
      if (status && status !== "NOERROR") {
        observations.push(observation("dns_status", host, { status }, index));
      }
    });
    const resolved = new Set(observations.map(item => item.target));
    const unresolved = salvage.records
      .map(raw => String(raw.host ?? "").toLowerCase())
      .filter(host => host && !resolved.has(host));
    for (const host of [...new Set(unresolved)]) {
      observations.push(observation("dns_unresolved", host, { reason: "no records returned" }, -1, "DERIVED"));
    }
    return { observations, malformed: salvage.malformed, notes: [] };
  },
};

export const subfinderDriver: ReconDriver = {
  id: "subfinder",
  capability: "subdomains.passive",
  executable: "subfinder",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "subfinder",
  // Captured: every passive source arrived at the proxy by hostname.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      domain: HOST,
      recursive: { type: "boolean" },
      sources: { type: "array", items: { type: "string", pattern: "^[a-z0-9_-]{1,40}$" }, maxItems: 20, uniqueItems: true },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 300000 },
    },
    required: ["domain"],
  },
  requestCeiling() {
    return 1;
  },
  build(args, context) {
    const domain = String(args.domain ?? "").trim().toLowerCase();
    if (!domain) throw new Error("domain is required.");
    const argv = ["-d", domain, "-json", "-silent"];
    if (args.recursive === true) argv.push("-recursive");
    const sources = asStringArray(args.sources, "sources", 20);
    if (sources.length) argv.push("-sources", sources.join(","));
    const timeoutMs = Number(args.timeoutMs ?? 120_000);
    argv.push("-timeout", String(Math.max(1, Math.ceil(timeoutMs / 1000))));
    const notes = ["passive enumeration; discovered hosts remain candidates until scope-validated"];
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, targets: [domain], requests: 1, notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const host = String(raw.host ?? "").trim().toLowerCase();
      if (!host) return;
      const source = typeof raw.source === "string" ? raw.source : undefined;
      const input = typeof raw.input === "string" ? raw.input : undefined;
      observations.push(observation("subdomain", host, {
        ...(source ? { source } : {}),
        ...(input ? { parent: input } : {}),
      }, index, "DERIVED"));
    });
    return { observations, malformed: salvage.malformed, notes: ["subdomains require DNS or HTTP verification before use"] };
  },
};

export const httpxDriver: ReconDriver = {
  id: "httpx",
  capability: "http.probe",
  executable: "httpx",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "httpx",
  // Captured: http://localhost:18080 arrived at the proxy as `localhost`.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      targets: { type: "array", items: HOST_REF, minItems: 1, maxItems: 256, uniqueItems: true },
      ports: { type: "array", items: { type: "integer", minimum: 1, maximum: 65535 }, maxItems: 32, uniqueItems: true },
      followRedirects: { type: "boolean" },
      maxRedirects: { type: "integer", minimum: 0, maximum: 10 },
      includeTls: { type: "boolean" },
      includeTechnologies: { type: "boolean" },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
      concurrency: { type: "integer", minimum: 1, maximum: 50 },
    },
    required: ["targets"],
  },
  requestCeiling(args) {
    const targets = asStringArray(args.targets, "targets", 256).length;
    const ports = Array.isArray(args.ports) && args.ports.length ? args.ports.length : 1;
    return Math.max(1, targets * ports * 2);
  },
  build(args, context) {
    const targets = asStringArray(args.targets, "targets", 256);
    if (!targets.length) throw new Error("targets must contain at least one host or URL.");
    const argv = ["-json", "-silent", "-sc", "-cl", "-title", "-td", "-server", "-timeout", String(Math.max(1, Math.round(Number(args.timeoutMs ?? 10_000) / 1000)))];
    if (args.followRedirects !== false) argv.push("-follow-redirects", "-max-redirects", String(Number(args.maxRedirects ?? 3)));
    if (args.includeTls !== false) argv.push("-tls-grab");
    const ports = Array.isArray(args.ports) ? args.ports.map(Number).filter(Number.isInteger) : [];
    if (ports.length) argv.push("-ports", ports.join(","));
    const concurrency = Number(args.concurrency ?? 10);
    if (Number.isInteger(concurrency)) argv.push("-threads", String(Math.min(50, Math.max(1, concurrency))));
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, stdin: `${targets.join("\n")}\n`, targets, requests: targets.length, notes: [] };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const url = String(raw.url ?? raw.input ?? "");
      if (!url) return;
      const attributes: Record<string, unknown> = {};
      if (typeof raw.status_code === "number") attributes.status = raw.status_code;
      if (typeof raw.content_length === "number") attributes.contentLength = raw.content_length;
      if (typeof raw.title === "string" && raw.title) attributes.title = raw.title;
      if (typeof raw.webserver === "string" && raw.webserver) attributes.server = raw.webserver;
      const tech = strings(raw.tech);
      if (tech.length) attributes.technologies = tech;
      if (typeof raw.host === "string" && raw.host) attributes.host = raw.host;
      const tls = record(raw.tls);
      const tlsAttributes: Record<string, unknown> = {};
      if (typeof tls.subject_cn === "string") tlsAttributes.subjectCn = tls.subject_cn;
      if (typeof tls.issuer_cn === "string") tlsAttributes.issuerCn = tls.issuer_cn;
      const san = strings(tls.subject_an);
      if (san.length) tlsAttributes.subjectAltNames = san;
      if (Object.keys(tlsAttributes).length) attributes.tls = tlsAttributes;
      if (typeof raw.final_url === "string" && raw.final_url !== url) attributes.redirectedTo = raw.final_url;
      observations.push(observation("http_service", url, attributes, index));
    });
    return { observations, malformed: salvage.malformed, notes: [] };
  },
};

export const naabuDriver: ReconDriver = {
  id: "naabu",
  capability: "network.ports",
  executable: "naabu",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "naabu",
  egress: {
    httpProxy: false,
    socks5RemoteDns: true,
    namespace: false,
    tcp: true,
    udp: false,
    rawSockets: false,
    // Captured: `naabu -host localhost -proxy 127.0.0.1:PORT` made the proxy
    // connect to `127.0.0.1:18080`, so naabu resolved the name itself and the
    // proxy only ever saw an address. Under a remote-only policy that is a DNS
    // leak, so naabu is refused rather than trusted.
    remoteDns: false,
    // Captured help: `-proxy string  socks5 proxy (ip[:port] / fqdn[:port])`.
    proxyArgument: { flag: "-proxy", form: "host-port" },
    proxyRefusal: args => (args.scanType === "syn"
      ? "a SYN scan emits raw packets that cannot travel through a SOCKS proxy; use scanType connect under a proxy route."
      : null),
  },
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      hosts: { type: "array", items: HOST, minItems: 1, maxItems: 64, uniqueItems: true },
      ports: { type: "array", items: { type: "integer", minimum: 1, maximum: 65535 }, maxItems: 1024, uniqueItems: true },
      topPorts: { type: "string", enum: ["100", "1000", "full"] },
      scanType: { type: "string", enum: ["connect", "syn"] },
      rate: { type: "integer", minimum: 1, maximum: 5000 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["hosts"],
  },
  requestCeiling(args) {
    const hosts = asStringArray(args.hosts, "hosts", 64).length;
    const ports = Array.isArray(args.ports) && args.ports.length ? args.ports.length : Number(args.topPorts ?? 100) || 100;
    return Math.max(1, hosts * ports);
  },
  build(args, context) {
    const hosts = asStringArray(args.hosts, "hosts", 64);
    if (!hosts.length) throw new Error("hosts must contain at least one hostname or address.");
    const argv = ["-json", "-silent", "-no-color"];
    const ports = Array.isArray(args.ports) ? args.ports.map(Number).filter(Number.isInteger) : [];
    if (ports.length) argv.push("-p", ports.join(","));
    else argv.push("-top-ports", String(args.topPorts ?? "100"));
    if (args.scanType === "syn") argv.push("-s", "s");
    const rate = Number(args.rate ?? 500);
    if (Number.isInteger(rate)) argv.push("-rate", String(Math.min(5000, Math.max(1, rate))));
    argv.push("-timeout", String(Math.max(1, Math.round(Number(args.timeoutMs ?? 120_000) / 1000))));
    const notes = ["open ports are observations, not identified services"];
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, stdin: `${hosts.join("\n")}\n`, targets: hosts, requests: hosts.length, notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const port = Number(raw.port);
      const host = String(raw.host ?? raw.ip ?? "");
      if (!host || !Number.isInteger(port)) return;
      observations.push(observation("open_port", `${host}:${port}`, {
        host,
        port,
        protocol: typeof raw.protocol === "string" ? raw.protocol : "tcp",
        ...(typeof raw.ip === "string" ? { address: raw.ip } : {}),
        ...(raw.tls === true ? { tls: true } : {}),
      }, index));
    });
    return { observations, malformed: salvage.malformed, notes: ["service identification requires a follow-up protocol probe"] };
  },
};

export interface NmapServiceRecord {
  host: string;
  port: number;
  protocol: string;
  state: string;
  service?: string;
  product?: string;
  version?: string;
  confidence?: number;
}

/** Parses bounded nmap XML output without treating an open port as a finding. */
export function parseNmapXml(text: string): { records: NmapServiceRecord[]; malformed: number; notes: string[] } {
  const records: NmapServiceRecord[] = [];
  let malformed = 0;
  const notes: string[] = [];
  const hosts = text.match(/<host(?:\s[^>]*)?>[\s\S]*?<\/host>/gi) ?? [];
  for (const hostXml of hosts) {
    const address = /<address\s+[^>]*addr=["']([^"']+)["'][^>]*>/i.exec(hostXml)?.[1];
    if (!address) { malformed += 1; continue; }
    const portsXml = /<ports>([\s\S]*?)<\/ports>/i.exec(hostXml)?.[1] ?? "";
    for (const portXml of portsXml.match(/<port(?:\s[^>]*)?>[\s\S]*?<\/port>/gi) ?? []) {
      const port = Number(/<port\s+[^>]*portid=["'](\d+)["'][^>]*>/i.exec(portXml)?.[1]);
      const protocol = /<port\s+[^>]*protocol=["']([^"']+)["'][^>]*>/i.exec(portXml)?.[1] ?? "tcp";
      const state = /<state\s+[^>]*state=["']([^"']+)["'][^>]*>/i.exec(portXml)?.[1];
      if (!Number.isInteger(port) || !state) { malformed += 1; continue; }
      const service = /<service\s+[^>]*name=["']([^"']+)["'][^>]*>/i.exec(portXml)?.[1];
      const product = /<service\s+[^>]*product=["']([^"']+)["'][^>]*>/i.exec(portXml)?.[1];
      const version = /<service\s+[^>]*version=["']([^"']+)["'][^>]*>/i.exec(portXml)?.[1];
      const confidence = Number(/<service\s+[^>]*conf=["'](\d+)["'][^>]*>/i.exec(portXml)?.[1]);
      records.push({ host: address, port, protocol, state, ...(service ? { service } : {}), ...(product ? { product } : {}), ...(version ? { version } : {}), ...(Number.isInteger(confidence) ? { confidence } : {}) });
    }
  }
  if (!hosts.length) notes.push("nmap returned no host elements");
  return { records, malformed, notes };
}

export const nmapDriver: ReconDriver = {
  id: "nmap",
  capability: "network.services",
  executable: "nmap",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "Nmap",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      hosts: { type: "array", items: HOST, minItems: 1, maxItems: 64, uniqueItems: true },
      ports: { type: "array", items: { type: "integer", minimum: 1, maximum: 65535 }, minItems: 1, maxItems: 1024, uniqueItems: true },
      serviceDetection: { type: "boolean" },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["hosts", "ports"],
  },
  requestCeiling(args) {
    const hosts = asStringArray(args.hosts, "hosts", 64).length;
    const ports = asStringArray(args.ports, "ports", 1024).length;
    return Math.max(1, hosts * ports);
  },
  build(args) {
    const hosts = asStringArray(args.hosts, "hosts", 64);
    const ports = (Array.isArray(args.ports) ? args.ports : []).map(Number).filter(Number.isInteger);
    if (!hosts.length || !ports.length) throw new Error("hosts and ports are required.");
    const argv = ["-n", "-Pn", "-T3", "-p", ports.join(","), "-oX", "-"];
    if (args.serviceDetection !== false) argv.push("-sV", "--version-light");
    const timeoutMs = Number(args.timeoutMs ?? 120_000);
    argv.push("--host-timeout", `${Math.max(1, Math.round(timeoutMs / 1000))}s`, ...hosts);
    return { argv, targets: hosts, requests: hosts.length * ports.length, notes: ["service/version records require independent application-level validation"] };
  },
  parse(stdout) {
    const parsed = parseNmapXml(stdout);
    const observations = parsed.records.map((record, index) => observation(
      record.state === "open" ? "network_service" : "network_port_state",
      `${record.host}:${record.port}/${record.protocol}`,
      { ...record }, index,
    ));
    return { observations, malformed: parsed.malformed, notes: parsed.notes };
  },
};

export const katanaDriver: ReconDriver = {
  id: "katana",
  capability: "web.crawl",
  executable: "katana",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "katana",
  // Captured: 13 proxied connections, each by hostname.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      targets: { type: "array", items: HOST_REF, minItems: 1, maxItems: 32, uniqueItems: true },
      maxDepth: { type: "integer", minimum: 1, maximum: 10 },
      maxUrls: { type: "integer", minimum: 1, maximum: 10000 },
      javascript: { type: "boolean" },
      formExtraction: { type: "boolean" },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
      concurrency: { type: "integer", minimum: 1, maximum: 50 },
    },
    required: ["targets"],
  },
  requestCeiling(args) {
    return Math.min(10_000, Math.max(1, Number(args.maxUrls ?? 500)));
  },
  build(args, context) {
    const targets = asStringArray(args.targets, "targets", 32);
    if (!targets.length) throw new Error("targets must contain at least one URL.");
    const argv = ["-jsonl", "-silent", "-no-color", "-d", String(Number(args.maxDepth ?? 3)), "-timeout", String(Math.max(1, Math.round(Number(args.timeoutMs ?? 120_000) / 1000)))];
    if (args.javascript !== false) argv.push("-jc");
    if (args.formExtraction !== false) argv.push("-fx");
    argv.push("-c", String(Math.min(50, Math.max(1, Number(args.concurrency ?? 10)))));
    argv.push("-u", targets[0]);
    const notes = targets.length > 1 ? ["katana crawls one seed per invocation; only the first target was used"] : [];
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, targets: [targets[0]], requests: Math.min(10_000, Math.max(1, Number(args.maxUrls ?? 500))), notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const request = record(raw.request);
      const response = record(raw.response);
      const endpoint = String(request.endpoint ?? "");
      if (!endpoint) return;
      const attributes: Record<string, unknown> = { method: typeof request.method === "string" ? request.method : "GET" };
      if (typeof response.status_code === "number") attributes.status = response.status_code;
      if (typeof response.content_type === "string") attributes.contentType = response.content_type;
      const tech = strings(response.technologies);
      if (tech.length) attributes.technologies = tech;
      observations.push(observation("web_route", endpoint, attributes, index));
    });
    return { observations, malformed: salvage.malformed, notes: [] };
  },
};

export const uncoverDriver: ReconDriver = {
  id: "uncover",
  capability: "internet.assets",
  executable: "uncover",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "uncover",
  // Captured help: `-proxy string  http proxy to use with uncover`.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      query: { type: "string", minLength: 3, maxLength: 512 },
      engines: {
        type: "array",
        items: { type: "string", enum: ["shodan", "censys", "fofa", "netlas", "quake", "hunter", "zoomeye", "criminalip"] },
        minItems: 1,
        maxItems: 8,
        uniqueItems: true,
      },
      limit: { type: "integer", minimum: 1, maximum: 200 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 120000 },
    },
    required: ["query", "engines"],
  },
  requestCeiling(args) {
    return Math.max(1, Number(args.limit ?? 100));
  },
  build(args, context) {
    const query = String(args.query ?? "").trim();
    if (!query) throw new Error("query is required.");
    const engines = asStringArray(args.engines, "engines", 8);
    if (!engines.length) throw new Error("at least one engine is required.");
    const limit = Number(args.limit ?? 100);
    const argv = ["-q", query, "-json", "-silent", "-e", engines.join(","), "-limit", String(Math.min(200, Math.max(1, limit)))];
    const notes = ["third-party asset data; results are candidates, never in-scope by default"];
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, targets: [query], requests: Math.min(200, Math.max(1, limit)), notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const host = String(raw.host ?? "").trim();
      if (!host) return;
      const attributes: Record<string, unknown> = {};
      if (typeof raw.ip === "string") attributes.address = raw.ip;
      if (raw.port !== undefined) attributes.port = Number(raw.port);
      if (typeof raw.app === "string" && raw.app) attributes.application = raw.app;
      if (typeof raw.source === "string" && raw.source) attributes.source = raw.source;
      observations.push(observation("internet_asset", host, attributes, index, "DERIVED"));
    });
    return { observations, malformed: salvage.malformed, notes: ["asset requires scope validation before any probe"] };
  },
};

export interface NucleiTemplateSelection {
  templateIds: string[];
  tags: string[];
  severities: string[];
}

export const nucleiDriver: ReconDriver = {
  id: "nuclei",
  capability: "vulnerabilities.scan",
  executable: "nuclei",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "nuclei",
  // Captured: the proxied request reached the origin by hostname.
  egress: urlProxy("-proxy", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      targets: { type: "array", items: HOST_REF, minItems: 1, maxItems: 128, uniqueItems: true },
      templateIds: { type: "array", items: { type: "string", pattern: "^[a-zA-Z0-9_.:/-]{1,200}$" }, maxItems: 64, uniqueItems: true },
      tags: { type: "array", items: { type: "string", pattern: "^[a-z0-9_,-]{1,80}$" }, maxItems: 32, uniqueItems: true },
      severity: {
        type: "array",
        items: { type: "string", enum: ["info", "low", "medium", "high", "critical"] },
        minItems: 1,
        maxItems: 5,
        uniqueItems: true,
      },
      rateLimit: { type: "integer", minimum: 1, maximum: 500 },
      concurrency: { type: "integer", minimum: 1, maximum: 50 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["targets", "severity"],
  },
  requestCeiling(args) {
    const targets = asStringArray(args.targets, "targets", 128).length;
    const templates = Array.isArray(args.templateIds) && args.templateIds.length ? args.templateIds.length : 200;
    return Math.max(1, targets * Math.min(templates, 500));
  },
  build(args, context) {
    const targets = asStringArray(args.targets, "targets", 128);
    if (!targets.length) throw new Error("targets must contain at least one host or URL.");
    const severities = asStringArray(args.severity, "severity", 5);
    if (!severities.length) throw new Error("severity must contain at least one level.");
    const argv = ["-jsonl", "-silent", "-no-color", "-severity", severities.join(",")];
    const templateIds = asStringArray(args.templateIds, "templateIds", 64);
    if (templateIds.length) argv.push("-t", templateIds.join(","));
    const tags = asStringArray(args.tags, "tags", 32);
    if (tags.length) argv.push("-tags", tags.join(","));
    argv.push("-rate-limit", String(Math.min(500, Math.max(1, Number(args.rateLimit ?? 50)))));
    argv.push("-c", String(Math.min(50, Math.max(1, Number(args.concurrency ?? 10)))));
    argv.push("-timeout", String(Math.max(1, Math.round(Number(args.timeoutMs ?? 300_000) / 1000))));
    const notes = templateIds.length || tags.length ? [] : ["no template selector supplied; severity filter only"];
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, stdin: `${targets.join("\n")}\n`, targets, requests: Math.max(1, Number(args.rateLimit ?? 50)), notes };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const matchedAt = String(raw["matched-at"] ?? raw.host ?? "");
      if (!matchedAt) return;
      const info = record(raw.info);
      const templateId = String(raw["template-id"] ?? "");
      const attributes: Record<string, unknown> = {
        templateId,
        severity: typeof info.severity === "string" ? info.severity : "unknown",
        name: typeof info.name === "string" ? info.name : templateId,
        ...(typeof raw.type === "string" ? { matcherType: raw.type } : {}),
        ...(typeof raw["matcher-name"] === "string" ? { matcherName: raw["matcher-name"] } : {}),
      };
      const references = strings(info.reference);
      if (references.length) attributes.references = references.slice(0, 5);
      const tags = strings(info.tags);
      if (tags.length) attributes.tags = tags;
      observations.push(observation("vulnerability_lead", matchedAt, attributes, index, "DERIVED"));
    });
    return { artifactsOnly: true, observations, malformed: salvage.malformed, notes: ["template matches are leads requiring effect-specific verification"] } as ProviderParseResult;
  },
};

export const ffufDriver: ReconDriver = {
  id: "ffuf",
  capability: "web.content-discovery",
  executable: "ffuf",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "ffuf",
  // Captured: `-x socks5://...` reached the origin by hostname.
  egress: urlProxy("-x", true),
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      baseUrl: HOST_REF,
      wordlist: { type: "string", pattern: "^[A-Za-z0-9._-]{1,120}$" },
      method: { type: "string", enum: ["GET", "HEAD", "POST"] },
      extensions: { type: "array", items: { type: "string", pattern: "^[a-z0-9]{1,10}$" }, maxItems: 10, uniqueItems: true },
      matchStatus: { type: "array", items: { type: "integer", minimum: 100, maximum: 599 }, maxItems: 20, uniqueItems: true },
      filterStatus: { type: "array", items: { type: "integer", minimum: 100, maximum: 599 }, maxItems: 20, uniqueItems: true },
      rate: { type: "integer", minimum: 1, maximum: 500 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["baseUrl", "wordlist"],
  },
  requestCeiling(args) {
    return Math.max(1, Number(args.rate ?? 50) * 60);
  },
  build(args, context) {
    const baseUrl = String(args.baseUrl ?? "").trim();
    if (!baseUrl) throw new Error("baseUrl is required.");
    const wordlist = String(args.wordlist ?? "").trim();
    if (!/^[A-Za-z0-9._-]{1,120}$/.test(wordlist)) throw new Error("wordlist must be a bare filename from the operator wordlist directory.");
    if (!context.wordlistRoot) throw new Error("No operator wordlist directory is configured for this workspace.");
    const url = baseUrl.includes("FUZZ") ? baseUrl : `${baseUrl.replace(/\/+$/, "")}/FUZZ`;
    const argv = ["-u", url, "-w", `${context.wordlistRoot}/${wordlist}`, "-json", "-s", "-noninteractive"];
    if (args.method) argv.push("-X", String(args.method));
    const extensions = asStringArray(args.extensions, "extensions", 10);
    if (extensions.length) argv.push("-e", extensions.map(ext => `.${ext}`).join(","));
    const match = Array.isArray(args.matchStatus) ? args.matchStatus.map(Number).filter(Number.isInteger) : [];
    const filter = Array.isArray(args.filterStatus) ? args.filterStatus.map(Number).filter(Number.isInteger) : [];
    argv.push("-mc", (match.length ? match : [200, 204, 301, 302, 307, 401, 403]).join(","));
    if (filter.length) argv.push("-fc", filter.join(","));
    argv.push("-rate", String(Math.min(500, Math.max(1, Number(args.rate ?? 50)))));
    argv.push("-maxtime", String(Math.max(1, Math.round(Number(args.timeoutMs ?? 300_000) / 1000))));
    if (context.egress) argv.push(...context.egress.proxyArgv);
    return { argv, targets: [baseUrl], requests: Math.max(1, Number(args.rate ?? 50) * 60), notes: ["content discovery results are observations, not findings"] };
  },
  parse(stdout) {
    const salvage = salvageJsonLines<Record<string, unknown>>(stdout);
    const observations: NormalizedObservation[] = [];
    salvage.records.forEach((raw, index) => {
      const url = String(raw.url ?? "");
      if (!url) return;
      const input = record(raw.input);
      const attributes: Record<string, unknown> = {};
      if (typeof raw.status === "number") attributes.status = raw.status;
      if (typeof raw.length === "number") attributes.contentLength = raw.length;
      if (typeof raw.words === "number") attributes.words = raw.words;
      if (typeof raw.lines === "number") attributes.lines = raw.lines;
      if (Object.keys(input).length) attributes.input = input;
      if (typeof raw.redirectlocation === "string" && raw.redirectlocation) attributes.redirectLocation = raw.redirectlocation;
      observations.push(observation("web_resource", url, attributes, index));
    });
    return { observations, malformed: salvage.malformed, notes: [] };
  },
};

export const RECON_DRIVERS: readonly ReconDriver[] = [
  subfinderDriver,
  dnsxDriver,
  httpxDriver,
  katanaDriver,
  naabuDriver,
  nmapDriver,
  ffufDriver,
  nucleiDriver,
  uncoverDriver,
];

export function driverFor(capability: string, providerId?: string): ReconDriver | undefined {
  return RECON_DRIVERS.find(driver => driver.capability === capability && (!providerId || driver.id === providerId));
}
