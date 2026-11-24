import { spawn } from "node:child_process";
import type { ProviderReadiness } from "./capabilities.js";

export interface SupportedVersion {
  minimum?: string;
  maximumExclusive?: string;
}

export interface ExecutableProbe {
  providerId: string;
  executable: string;
  versionArgs: readonly string[];
  versionPattern: RegExp;
  supportedVersion?: SupportedVersion;
  timeoutMs?: number;
}

export type ProbeResult =
  | { status: "completed"; exitCode: number | null; stdout: string; stderr: string }
  | { status: "missing" | "timed-out"; error?: string };

export type ProbeRunner = (probe: ExecutableProbe) => Promise<ProbeResult>;

export interface DiscoveryOptions {
  concurrency?: number;
}

function parseVersion(value: string): number[] | null {
  if (!/^\d+(?:\.\d+){0,3}$/.test(value)) return null;
  return value.split(".").map(Number);
}

function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`Invalid semantic version comparison: ${left}, ${right}`);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function expectedVersion(range: SupportedVersion): string {
  return [range.minimum ? `>=${range.minimum}` : "", range.maximumExclusive ? `<${range.maximumExclusive}` : ""]
    .filter(Boolean)
    .join(" ");
}

function inspectResult(probe: ExecutableProbe, result: ProbeResult): ProviderReadiness {
  if (result.status === "missing") {
    return { state: "unavailable", reason: `executable missing: ${probe.executable}` };
  }
  if (result.status === "timed-out") {
    return { state: "unavailable", reason: `version probe timed out: ${probe.executable}` };
  }
  if (result.status !== "completed") {
    return { state: "unavailable", reason: `version probe failed: ${probe.executable}` };
  }
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.exitCode ?? "unknown"}`;
    return { state: "unavailable", reason: `version probe failed: ${detail}` };
  }

  const output = `${result.stdout}\n${result.stderr}`;
  probe.versionPattern.lastIndex = 0;
  const match = probe.versionPattern.exec(output);
  const version = match?.[1];
  if (!version || !parseVersion(version)) return { state: "available", reason: "version not recognized" };

  const supported = probe.supportedVersion;
  const incompatible = supported && (
    (supported.minimum !== undefined && compareVersions(version, supported.minimum) < 0)
    || (supported.maximumExclusive !== undefined && compareVersions(version, supported.maximumExclusive) >= 0)
  );
  if (incompatible) {
    return {
      state: "unavailable",
      version,
      reason: `unsupported version ${version}; expected ${expectedVersion(supported)}`,
    };
  }
  return { state: "validated", version };
}

export const runExecutableProbe: ProbeRunner = probe => new Promise(resolve => {
  const child = spawn(probe.executable, [...probe.versionArgs], {
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  let stdout = "";
  let stderr = "";
  let settled = false;
  const finish = (result: ProbeResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.on("error", error => {
    const code = (error as NodeJS.ErrnoException).code;
    finish(code === "ENOENT"
      ? { status: "missing", error: code }
      : { status: "completed", exitCode: null, stdout, stderr: error.message });
  });
  child.on("close", exitCode => finish({ status: "completed", exitCode, stdout, stderr }));
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    finish({ status: "timed-out", error: `version probe exceeded ${probe.timeoutMs ?? 2_000}ms` });
  }, probe.timeoutMs ?? 2_000);
});

export async function discoverProviders(
  probes: readonly ExecutableProbe[],
  runner: ProbeRunner = runExecutableProbe,
  options: DiscoveryOptions = {},
): Promise<Record<string, ProviderReadiness>> {
  const seen = new Set<string>();
  for (const probe of probes) {
    if (seen.has(probe.providerId)) throw new Error(`Duplicate provider probe: ${probe.providerId}`);
    seen.add(probe.providerId);
  }

  const concurrency = options.concurrency ?? 4;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32) {
    throw new Error("Discovery concurrency must be an integer between 1 and 32.");
  }

  const output: Record<string, ProviderReadiness> = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < probes.length) {
      const probe = probes[cursor++];
      try {
        output[probe.providerId] = inspectResult(probe, await runner(probe));
      } catch (error) {
        output[probe.providerId] = {
          state: "unavailable",
          reason: `version probe failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, probes.length) }, worker));
  return Object.fromEntries(probes.map(probe => [probe.providerId, output[probe.providerId]]));
}
