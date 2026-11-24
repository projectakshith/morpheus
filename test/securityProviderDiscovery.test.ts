import test from "node:test";
import assert from "node:assert/strict";
import {
  discoverProviders,
  type ExecutableProbe,
  type ProbeResult,
} from "../src/security/providerDiscovery";

const probes: ExecutableProbe[] = [
  {
    providerId: "dnsx",
    executable: "dnsx",
    versionArgs: ["-version"],
    versionPattern: /(?:Current Version:\s*|v)(\d+\.\d+\.\d+)/i,
    supportedVersion: { minimum: "1.2.0", maximumExclusive: "2.0.0" },
  },
  {
    providerId: "subfinder",
    executable: "subfinder",
    versionArgs: ["-version"],
    versionPattern: /v(\d+\.\d+\.\d+)/i,
    supportedVersion: { minimum: "2.6.0" },
  },
];

function runner(results: Record<string, ProbeResult>) {
  return async (probe: ExecutableProbe): Promise<ProbeResult> => results[probe.providerId];
}

test("provider discovery validates compatible executable versions", async () => {
  const readiness = await discoverProviders(probes, runner({
    dnsx: { status: "completed", exitCode: 0, stdout: "dnsx Current Version: 1.2.2", stderr: "" },
    subfinder: { status: "completed", exitCode: 0, stdout: "", stderr: "subfinder v2.6.5" },
  }));

  assert.deepEqual(readiness, {
    dnsx: { state: "validated", version: "1.2.2" },
    subfinder: { state: "validated", version: "2.6.5" },
  });
});

test("provider discovery distinguishes missing, timed out, incompatible, and unparseable tools", async () => {
  const readiness = await discoverProviders([
    ...probes,
    { ...probes[0], providerId: "old-dnsx" },
    { ...probes[0], providerId: "unknown-dnsx" },
  ], runner({
    dnsx: { status: "missing", error: "ENOENT" },
    subfinder: { status: "timed-out", error: "version probe exceeded 2000ms" },
    "old-dnsx": { status: "completed", exitCode: 0, stdout: "dnsx v1.1.9", stderr: "" },
    "unknown-dnsx": { status: "completed", exitCode: 0, stdout: "development build", stderr: "" },
  }));

  assert.deepEqual(readiness, {
    dnsx: { state: "unavailable", reason: "executable missing: dnsx" },
    subfinder: { state: "unavailable", reason: "version probe timed out: subfinder" },
    "old-dnsx": { state: "unavailable", version: "1.1.9", reason: "unsupported version 1.1.9; expected >=1.2.0 <2.0.0" },
    "unknown-dnsx": { state: "available", reason: "version not recognized" },
  });
});

test("provider discovery bounds concurrency and isolates probe failures", async () => {
  let active = 0;
  let maximumActive = 0;
  const many = Array.from({ length: 7 }, (_, index): ExecutableProbe => ({
    providerId: `provider-${index}`,
    executable: `tool-${index}`,
    versionArgs: ["--version"],
    versionPattern: /v(\d+\.\d+\.\d+)/,
  }));

  const readiness = await discoverProviders(many, async probe => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active -= 1;
    if (probe.providerId === "provider-3") throw new Error("probe crashed");
    return { status: "completed", exitCode: 0, stdout: "tool v1.0.0", stderr: "" };
  }, { concurrency: 2 });

  assert.equal(maximumActive, 2);
  assert.deepEqual(readiness["provider-3"], { state: "unavailable", reason: "version probe failed: probe crashed" });
  assert.equal(readiness["provider-6"].state, "validated");
});

test("provider discovery rejects duplicate provider probes before execution", async () => {
  await assert.rejects(
    discoverProviders([probes[0], { ...probes[0] }], async () => {
      throw new Error("must not execute");
    }),
    /Duplicate provider probe: dnsx/,
  );
});
