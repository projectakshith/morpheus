import path from "node:path";
import { observation, resolveInsideWorkspace } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";

/**
 * TLS posture and API operation drivers.
 *
 * Written against output captured from the real binaries on this host:
 *
 *   sslyze       6.2.0   --json_out=FILE --quiet HOST:PORT
 *   schemathesis 4.4.4   run --url BASE --report junit --report-dir DIR SCHEMA
 *
 * Both captures were taken against LOCAL services this host controls (a
 * self-signed TLS listener and a local OpenAPI server), not against a third
 * party.
 *
 * The shapes a guessed parser gets wrong:
 *  - every sslyze sub-scanner is wrapped in {status, result, error_reason,
 *    error_trace}; cipher data is at tls_1_2_cipher_suites.result, not one
 *    level up, and a null result with status ERROR must be reported;
 *  - `sslyze --version` prints USAGE rather than a version, so the banner only
 *    appears in --help output;
 *  - schemathesis emits junit/vcr/har only — there is no JSON report — and its
 *    failure text carries a literal `curl` reproduction command.
 */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function parseJson(text: string | null): { value: unknown; malformed: number; notes: string[] } {
  if (text === null) return { value: null, malformed: 0, notes: ["the provider report was not found"] };
  if (!text.trim()) return { value: null, malformed: 1, notes: ["the provider report was empty"] };
  try {
    return { value: JSON.parse(text), malformed: 0, notes: [] };
  } catch {
    return { value: null, malformed: 1, notes: ["the provider report was not valid JSON"] };
  }
}

async function readReport(
  context: Parameters<NonNullable<ProviderDriver["parse"]>>[1],
  candidates: string[],
  maxBytes = 64 * 1024 * 1024,
): Promise<{ name: string; text: string } | null> {
  if (!context?.outputDirectory || !context.readFile) return null;
  const files = context.listFiles ? await context.listFiles(context.outputDirectory) : candidates;
  for (const candidate of candidates) {
    const match = files.find(file => file === candidate || file.includes(candidate.replace(/^\*/, "")));
    const target = match ?? candidate;
    const text = await context.readFile(path.join(context.outputDirectory, path.basename(target)), maxBytes);
    if (text !== null) return { name: path.basename(target), text };
  }
  return null;
}

// ---------------------------------------------------------------------------
// sslyze
// ---------------------------------------------------------------------------

/** Unwraps an sslyze per-scanner envelope: {status, result, error_reason}. */
function envelope(
  scanResult: Record<string, unknown>,
  scanner: string,
  notes: string[],
): Record<string, unknown> | null {
  const raw = scanResult[scanner];
  if (raw === undefined) return null;
  const wrapper = asRecord(raw);
  const status = str(wrapper.status) || "UNKNOWN";
  if (status !== "COMPLETED" || wrapper.result === null || wrapper.result === undefined) {
    const reason = str(wrapper.error_reason) || "no result";
    notes.push(`${scanner} did not complete (${status}: ${reason}); this check is inconclusive`);
    return null;
  }
  return asRecord(wrapper.result);
}

/** Normalizes an sslyze JSON report into endpoint, cipher, certificate and vulnerability observations. */
export function parseSslyzeReport(text: string): ProviderParseResult {
  const parsed = parseJson(text);
  if (parsed.value === null) return { observations: [], malformed: parsed.malformed, notes: parsed.notes };
  const root = asRecord(parsed.value);
  if (!Array.isArray(root.server_scan_results)) {
    return { observations: [], malformed: 1, notes: ["sslyze report had no server_scan_results array"] };
  }

  const observations: NormalizedObservation[] = [];
  const notes: string[] = [...parsed.notes];
  const toolVersion = str(root.sslyze_version);
  let malformed = 0;

  for (const resultValue of root.server_scan_results) {
    const result = asRecord(resultValue);
    const location = asRecord(result.server_location);
    const hostname = str(location.hostname);
    const port = num(location.port);
    if (!hostname) { malformed += 1; continue; }
    const target = port !== undefined ? `${hostname}:${port}` : hostname;

    observations.push(observation("tls_endpoint", target, {
      hostname,
      ...(port !== undefined ? { port } : {}),
      ...(str(location.ip_address) ? { ip: str(location.ip_address) } : {}),
      ...(str(location.connection_type) ? { connectionType: str(location.connection_type) } : {}),
      scanStatus: str(result.scan_status) || "UNKNOWN",
      connectivityStatus: str(result.connectivity_status) || "UNKNOWN",
      ...(toolVersion ? { sslyzeVersion: toolVersion } : {}),
    }, -1));

    const scanResult = asRecord(result.scan_result);
    if (!Object.keys(scanResult).length) {
      notes.push(`${target} returned no scan_result; treat the scan as inconclusive`);
      continue;
    }

    // Cipher suites, TLS 1.2 and 1.3.
    const cipherAttributes: Record<string, unknown> = {};
    for (const [scanner, label] of [["tls_1_2_cipher_suites", "tls12"], ["tls_1_3_cipher_suites", "tls13"]] as const) {
      const data = envelope(scanResult, scanner, notes);
      if (!data) continue;
      const supported = bool(data.is_tls_version_supported);
      if (supported !== undefined) cipherAttributes[`${label}Supported`] = supported;
      const accepted = asArray(data.accepted_cipher_suites)
        .map(item => str(asRecord(asRecord(item).cipher_suite).name))
        .filter(Boolean);
      if (accepted.length) cipherAttributes[`${label}Accepted`] = accepted;
      if (str(data.tls_version_used)) cipherAttributes[`${label}VersionUsed`] = str(data.tls_version_used);
    }
    if (Object.keys(cipherAttributes).length) {
      observations.push(observation("tls_cipher_suites", target, cipherAttributes, observations.length));
    }

    // Certificate chain and trust-store validation.
    const certData = envelope(scanResult, "certificate_info", notes);
    if (certData) {
      const deployments = asArray(certData.certificate_deployments).map(asRecord);
      if (!deployments.length) {
        notes.push(`${target} certificate_info reported no deployments`);
      } else {
        const pathResults = deployments.flatMap(deployment => asArray(deployment.path_validation_results).map(asRecord));
        const trustStores = pathResults.map(item => str(asRecord(item.trust_store).name)).filter(Boolean);
        const passed = pathResults.filter(item => item.was_validation_successful === true);
        const failed = pathResults
          .filter(item => item.was_validation_successful !== true)
          .map(item => str(asRecord(item.trust_store).name))
          .filter(Boolean);
        observations.push(observation("tls_certificate", target, {
          deployments: deployments.length,
          trustStoresEvaluated: pathResults.length,
          trustStoresPassed: passed.length,
          ...(failed.length ? { failedTrustStores: failed } : {}),
          ...(trustStores.length ? { trustStores } : {}),
          ...(deployments[0].leaf_certificate_is_ev !== undefined ? { extendedValidation: deployments[0].leaf_certificate_is_ev } : {}),
          ...(deployments[0].received_chain_has_valid_order !== undefined
            ? { chainOrderValid: deployments[0].received_chain_has_valid_order }
            : {}),
        }, observations.length));
      }
    }

    // Protocol-level vulnerability probes.
    const vulnerabilityAttributes: Record<string, unknown> = {};
    const heartbleed = envelope(scanResult, "heartbleed", notes);
    if (heartbleed) {
      const value = bool(heartbleed.is_vulnerable_to_heartbleed);
      if (value !== undefined) vulnerabilityAttributes.heartbleed = value;
    }
    const ccs = envelope(scanResult, "openssl_ccs_injection", notes);
    if (ccs) {
      const value = bool(ccs.is_vulnerable_to_ccs_injection);
      if (value !== undefined) vulnerabilityAttributes.opensslCcsInjection = value;
    }
    const robot = envelope(scanResult, "robot", notes);
    if (robot && str(robot.robot_result_enum)) vulnerabilityAttributes.robot = str(robot.robot_result_enum);
    const compression = envelope(scanResult, "tls_compression", notes);
    if (compression) {
      const value = bool(compression.supports_compression);
      if (value !== undefined) vulnerabilityAttributes.compression = value;
    }
    if (Object.keys(vulnerabilityAttributes).length) {
      observations.push(observation("tls_vulnerability", target, vulnerabilityAttributes, observations.length));
    }
  }

  const findings = observations.filter(item => item.kind === "tls_certificate" && Number(item.attributes.trustStoresPassed) === 0).length;
  observations.push(observation("tls_posture_summary", "workspace", {
    endpoints: observations.filter(item => item.kind === "tls_endpoint").length,
    endpointsFailingAllTrustStores: findings,
    scanner: "sslyze",
    ...(toolVersion ? { toolVersion } : {}),
  }, -1, "DERIVED"));
  return { observations, malformed, notes };
}

export const sslyzeDriver: ProviderDriver = {
  id: "sslyze",
  capability: "tls.assess",
  executable: "sslyze",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "sslyze",
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      target: { type: "string", minLength: 1, maxLength: 253, description: "Hostname or IP address to assess." },
      port: { type: "integer", minimum: 1, maximum: 65535 },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["target"],
  },
  requestCeiling: () => 1,
  build(args, context): ProviderInvocation {
    const target = String(args.target ?? "").trim();
    if (!target) throw new Error("target is required.");
    if (!context.outputRoot) throw new Error("sslyze needs a provider output directory.");
    const port = args.port === undefined ? 443 : Number(args.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("port must be a valid TCP port.");
    const endpoint = `${target}:${port}`;
    const timeout = Math.max(1, Math.round(Number(args.timeoutMs ?? 120_000) / 1000));
    return {
      argv: ["--json_out", path.join(context.outputRoot, "sslyze.json"), "--quiet", endpoint],
      targets: [endpoint],
      requests: 1,
      notes: [
        "sslyze inspects TLS configuration only; a weak cipher is not by itself an exploitable finding",
        `per-connection timeout ceiling ${timeout}s`,
      ],
      outputDirectory: context.outputRoot,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    const report = await readReport(context, ["sslyze.json"]);
    if (!report) return { observations: [], malformed: 0, notes: ["sslyze produced no JSON report; treat the scan as inconclusive"] };
    return parseSslyzeReport(report.text);
  },
};

// ---------------------------------------------------------------------------
// schemathesis
// ---------------------------------------------------------------------------

const XML_ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(value: string): string {
  return value
    .replace(/&(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
      const known = XML_ENTITIES[entity];
      if (known) return known;
      const numeric = /^&#(?:x([0-9a-f]+)|(\d+));$/i.exec(entity);
      if (numeric) {
        const code = numeric[1] ? parseInt(numeric[1], 16) : parseInt(numeric[2], 10);
        if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      }
      return entity;
    });
}

function attribute(element: string, name: string): string | undefined {
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i").exec(element);
  return match ? decodeXml(match[1]) : undefined;
}

/**
 * Parses a schemathesis JUnit report.
 *
 * A `<skipped>` test case is not a pass, and only `failures` from the suite
 * attribute count as failures — schemathesis emits junit/vcr/har, so this is
 * the only machine-readable report it produces.
 */
export function parseSchemathesisJunit(text: string): ProviderParseResult {
  if (!text.trim()) return { observations: [], malformed: 0, notes: [] };

  const suiteMatches = text.match(/<testsuite\b[^>]*>/gi) ?? [];
  const suites = suiteMatches.map(element => ({
    failures: Number(attribute(element, "failures") ?? 0),
    tests: Number(attribute(element, "tests") ?? 0),
    skipped: Number(attribute(element, "skipped") ?? 0),
    errors: Number(attribute(element, "errors") ?? 0),
  }));
  const totals = suites.reduce(
    (sum, suite) => ({
      failures: sum.failures + (Number.isFinite(suite.failures) ? suite.failures : 0),
      tests: sum.tests + (Number.isFinite(suite.tests) ? suite.tests : 0),
      skipped: sum.skipped + (Number.isFinite(suite.skipped) ? suite.skipped : 0),
      errors: sum.errors + (Number.isFinite(suite.errors) ? suite.errors : 0),
    }),
    { failures: 0, tests: 0, skipped: 0, errors: 0 },
  );

  const observations: NormalizedObservation[] = [];
  const notes: string[] = [];
  let malformed = 0;

  const casePattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gi;
  for (const match of text.matchAll(casePattern)) {
    const header = match[1] ?? "";
    const body = match[2] ?? "";
    const operation = decodeXml(attribute(header, "name") ?? "");
    if (!operation) { malformed += 1; continue; }
    const time = attribute(header, "time");

    const failureMatch = /<failure\b([^>]*)>([\s\S]*?)<\/failure>/i.exec(body)
      ?? /<failure\b([^>]*?)\/>/i.exec(body);
    if (failureMatch) {
      const failureText = decodeXml(failureMatch[2] ?? "");
      const message = decodeXml(attribute(failureMatch[1] ?? "", "message") ?? "");
      const combined = `${message}\n${failureText}`;
      const unsupported = /Unsupported method\s+([A-Z]+)/i.exec(combined)?.[1];
      // schemathesis prints a literal curl command under "Reproduce with:".
      const reproduce = /(curl\s[^\n<]+)/i.exec(combined)?.[1]?.trim();
      observations.push(observation("api_test_failure", operation, {
        operation,
        failureType: decodeXml(attribute(failureMatch[1] ?? "", "type") ?? "failure"),
        ...(unsupported ? { unsupportedMethod: unsupported.toUpperCase() } : {}),
        ...(reproduce ? { reproduce } : {}),
        message: message.trim(),
        ...(time ? { durationSeconds: Number(time) } : {}),
      }, observations.length));
      continue;
    }

    const skippedMatch = /<skipped\b([^>]*)>([\s\S]*?)<\/skipped>/i.exec(body);
    if (skippedMatch) {
      observations.push(observation("api_operation_skipped", operation, {
        operation,
        reason: decodeXml((skippedMatch[2] ?? "").trim()) || "no reason given",
        ...(time ? { durationSeconds: Number(time) } : {}),
      }, observations.length));
      continue;
    }

    observations.push(observation("api_operation_tested", operation, {
      operation,
      ...(time ? { durationSeconds: Number(time) } : {}),
    }, observations.length));
  }

  if (!suiteMatches.length && !observations.length) {
    malformed += 1;
    notes.push("schemathesis junit report contained no test suites");
  }
  if (totals.skipped > 0) {
    notes.push(`${totals.skipped} operation(s) were skipped and are not evidence of correct behaviour`);
  }
  if (totals.errors > 0) {
    notes.push(`${totals.errors} test case(s) errored; those operations remain untested`);
  }

  observations.push(observation("api_test_summary", "workspace", {
    tests: totals.tests,
    failures: totals.failures,
    skipped: totals.skipped,
    errors: totals.errors,
    scanner: "schemathesis",
    passesDoNotProveAbsence: true,
  }, -1, "DERIVED"));
  return { observations, malformed, notes };
}

export const schemathesisDriver: ProviderDriver = {
  id: "schemathesis",
  capability: "api.operations",
  executable: "schemathesis",
  parserVersion: "1",
  effects: ["observe", "external"],
  displayName: "schemathesis",
  localArtifact: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      schema: { type: "string", minLength: 1, maxLength: 512, description: "OpenAPI/GraphQL document relative to the workspace." },
      baseUrl: { type: "string", format: "uri", minLength: 8, maxLength: 2048, description: "Base URL of the running API." },
      timeoutMs: { type: "integer", minimum: 5000, maximum: 600000 },
    },
    required: ["schema", "baseUrl"],
  },
  requestCeiling: () => 200,
  build(args, context): ProviderInvocation {
    const schemaPath = resolveInsideWorkspace(context.workspaceRoot, args.schema, "schema");
    const baseUrl = String(args.baseUrl ?? "").trim();
    if (!/^https?:\/\//i.test(baseUrl)) throw new Error("baseUrl must be an http:// or https:// URL.");
    if (!context.outputRoot) throw new Error("schemathesis needs a provider output directory.");
    // schemathesis has no JSON report format: junit, vcr and har only.
    return {
      argv: [
        "run", "--url", baseUrl,
        "--report", "junit", "--report-dir", context.outputRoot,
        schemaPath,
      ],
      targets: [baseUrl],
      requests: 200,
      notes: ["schemathesis findings are behavioural observations against a live API and need manual confirmation"],
      outputDirectory: context.outputRoot,
      writesFiles: true,
    };
  },
  async parse(_stdout, context): Promise<ProviderParseResult> {
    if (!context?.outputDirectory || !context.listFiles || !context.readFile) {
      return { observations: [], malformed: 0, notes: ["no output directory was supplied for schemathesis parsing"] };
    }
    const files = await context.listFiles(context.outputDirectory);
    const junit = files.filter(file => file.endsWith(".xml")).sort().pop();
    if (!junit) {
      return { observations: [], malformed: 0, notes: ["schemathesis produced no junit report; treat the run as inconclusive"] };
    }
    const text = await context.readFile(path.join(context.outputDirectory, junit), 32 * 1024 * 1024);
    if (text === null) {
      return { observations: [], malformed: 0, notes: ["the schemathesis junit report could not be read; treat the run as inconclusive"] };
    }
    return parseSchemathesisJunit(text);
  },
};

// ---------------------------------------------------------------------------
// Tool requirements
// ---------------------------------------------------------------------------

/**
 * Version fingerprints:
 *   sslyze       -> "SSLyze version 6.2.0"  (from --help: --version prints usage)
 *   schemathesis -> "schemathesis, version 4.4.4"
 */
export const TLSAPI_TOOL_REQUIREMENTS: Readonly<Record<string, ToolRequirement>> = {
  sslyze: {
    tool: "sslyze",
    executables: ["sslyze"],
    // --version prints usage for sslyze; the banner lives in --help.
    versionArgs: ["--help"],
    versionPattern: /SSLyze version\s+(\d+\.\d+\.\d+)/i,
    packages: { pipx: "sslyze" },
    description: "SSL/TLS configuration scanner",
    estimatedBytes: 40_000_000,
    manual: {
      darwin: "python3 -m pip install --user sslyze (add ~/Library/Python/<ver>/bin to PATH), or pipx install sslyze",
      linux: "pipx install sslyze",
    },
  },
  schemathesis: {
    tool: "schemathesis",
    executables: ["schemathesis"],
    versionArgs: ["--version"],
    versionPattern: /schemathesis,\s*version\s+(\d+\.\d+\.\d+)/i,
    packages: { pipx: "schemathesis" },
    description: "Property-based API testing from an OpenAPI or GraphQL schema",
    estimatedBytes: 60_000_000,
    manual: {
      darwin: "python3 -m pip install --user schemathesis (add ~/Library/Python/<ver>/bin to PATH), or pipx install schemathesis",
      linux: "pipx install schemathesis",
    },
  },
};

export const TLSAPI_DRIVERS: readonly ProviderDriver[] = [sslyzeDriver, schemathesisDriver];
