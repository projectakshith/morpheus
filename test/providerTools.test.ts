import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import {
  createProviderInstallPlanTool,
  createProviderStatusTool,
  createProviderTools,
  providerReadinessReport,
  providerToolName,
} from "../src/tools/providerTools";
import { registeredDrivers, resolveDriver } from "../src/security/providers/registry";
import type { ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import type { BoundedProcessResult } from "../src/security/runtime/processRunner";

const NOW = new Date();
const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);

test("tool names are stable, lowercase identifiers derived from the capability", () => {
  for (const entry of registeredDrivers()) {
    const name = providerToolName(entry);
    assert.match(name, /^[a-z0-9_]+$/, `${entry.driver.id} produced an invalid tool name: ${name}`);
    assert.ok(!name.includes("."), "a dot would break provider tool naming");
  }
  assert.equal(providerToolName(resolveDriver("dns.resolve")!), "dns_resolve");
  assert.equal(providerToolName(resolveDriver("android.manifest")!), "android_manifest");
});

test("every provider tool declares a closed schema and a usable description", () => {
  const tools = createProviderTools();
  assert.ok(Object.keys(tools).length >= 11, "every registered capability must be exposed");

  for (const [name, tool] of Object.entries(tools)) {
    assert.equal(tool.name, name, "registered key must match the tool name");
    assert.equal(tool.parameters.type, "object", name);
    assert.equal(tool.parameters.additionalProperties, false, `${name} must reject unknown arguments`);
    assert.ok(tool.description.length > 80, `${name} needs a real description`);
    // Descriptions must state the execution contract, not just the capability.
    assert.match(tool.description, /authorization gate/, name);
    assert.match(tool.description, /coverage/, name);
  }
});

test("local-artifact tools are described as local and network tools by their effects", () => {
  const tools = createProviderTools();
  assert.match(tools.android_manifest.description, /local artifact/i);
  assert.match(tools.android_manifest.description, /no network traffic/i);
  assert.match(tools.dns_resolve.description, /effects:/i);
});

test("readiness gating hides providers that cannot run on this host", () => {
  const all = createProviderTools();
  assert.ok(all.dns_resolve, "without a readiness map every capability is offered");

  const gated = createProviderTools({ readiness: { dnsx: "unavailable", aapt2: "validated" } });
  assert.equal(gated.dns_resolve, undefined, "an unavailable provider must not be offered");
  assert.ok(gated.android_inventory, "a validated provider stays offered");
  assert.ok(gated.android_manifest, "providers without a readiness entry are unaffected");
});

test("family filtering limits the exposed capability set", () => {
  const androidOnly = createProviderTools({ families: ["android"] });
  assert.ok(Object.keys(androidOnly).every(name => name.startsWith("android_")));
  assert.equal(androidOnly.dns_resolve, undefined);
  assert.ok(androidOnly.android_signing);

  const reconOnly = createProviderTools({ families: ["recon"] });
  assert.ok(reconOnly.dns_resolve);
  assert.equal(reconOnly.android_manifest, undefined);
});

test("a tool result carries the outcome envelope, not a bare string", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-provider-tool-"));
  const workspace = path.join(root, "engagement");
  await fs.mkdir(workspace, { recursive: true });
  await fs.writeFile(path.join(workspace, "app.apk"), "PK-payload", "latin1");

  const xmltree = await fs.readFile(path.join(process.cwd(), "test", "fixtures", "android", "aapt2-xmltree.txt"), "utf8");
  const stdoutPath = path.join(root, "out.txt");
  await fs.writeFile(stdoutPath, xmltree, "utf8");

  const artifact = (file: string, text: string) => ({
    path: file, sha256: createHash("sha256").update(text).digest("hex"),
    sizeBytes: Buffer.byteLength(text), totalBytes: Buffer.byteLength(text), truncated: false,
  });
  const ledger = new BudgetLedger({ requests: 100, durationMs: 60_000, dataBytes: 1_048_576, concurrency: 4, targets: 10 });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool, executablePath: `/opt/fake/${requirement.executables[0]}`,
      executable: requirement.executables[0], env: {}, missingEnv: [], source: "sdk" as const, notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "2.20" }),
    runProcess: async (): Promise<BoundedProcessResult> => ({
      id: "r", status: "completed", exitCode: 0, signal: null,
      startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 2,
      stdout: artifact(stdoutPath, xmltree), stderr: artifact(stdoutPath, ""),
    }),
    resolveHost: async () => ["8.8.8.8"],
    ledgerFor: () => ledger,
    writeEvidence: async (_h, _p, invocationId) => path.join(root, `${invocationId}.json`),
  };

  const tools = createProviderTools({ deps, cwd: workspace });
  const result = await tools.android_manifest.execute({ apk: "app.apk" }, workspace, undefined, {
    invocationId: "tool-call-1", startedAt: Date.now(),
  });

  assert.equal(typeof result, "object");
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "success");
  assert.match(envelope.output, /status: success/);
  assert.match(envelope.output, /android\.manifest/);
  assert.match(envelope.output, /coverage: completed 1\/1/);
  assert.match(envelope.output, /sha256=/);
  const metadata = envelope.metadata as Record<string, any>;
  assert.equal(metadata.capability, "android.manifest");
  assert.equal(metadata.provider, "aapt2-manifest");
  assert.ok(metadata.observations > 0);
  assert.ok(metadata.artifacts.length === 2);
});

test("an unavailable provider tool reports its install plan instead of failing silently", async () => {
  const tools = createProviderTools({
    deps: {
      loadEngagement: async () => engagement,
      resolveProviderTool: (requirement) => ({
        tool: requirement.tool, executablePath: null, executable: requirement.executables[0],
        env: {}, missingEnv: [], source: "not-found" as const, notes: [],
      }),
      verifyProviderTool: async () => ({ state: "unavailable", reason: "not installed: dnsx" }),
      planProviderInstall: (requirement) => ({
        tool: requirement.tool, packageManager: "brew" as const,
        argv: ["brew", "install", requirement.tool], description: "install",
        estimatedBytes: null, requiresElevation: false,
        verify: { executable: requirement.executables[0], versionArgs: [...requirement.versionArgs] },
      }),
    },
  });

  const result = await tools.dns_resolve.execute({ names: ["example.edu"] }, process.cwd(), undefined, {
    invocationId: "tool-call-2", startedAt: Date.now(),
  });
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "invalid_arguments");
  assert.match(envelope.output, /status: blocked/);
  assert.match(envelope.output, /install plan/);
  assert.match(envelope.output, /brew install dnsx/);
  assert.match(envelope.output, /operator approval required/);
});

test("provider_status reports real host state and never invents a version", async () => {
  const rows = await providerReadinessReport();
  assert.ok(rows.length >= 11);
  for (const row of rows) {
    assert.ok(row.provider && row.capability && row.state);
    if (row.state === "validated") {
      assert.ok(row.version, `${row.provider} validated without a version`);
      assert.ok(row.path, `${row.provider} validated without a path`);
    }
    if (row.state === "unavailable") {
      assert.ok(row.reason, `${row.provider} unavailable without a reason`);
    }
  }

  const tool = createProviderStatusTool();
  const result = await tool.execute({});
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "success");
  assert.match(envelope.output, /host: /);
  assert.match(envelope.output, /providers: \d+\/\d+ usable/);
});

test("the install plan tool can never install anything", async () => {
  const tool = createProviderInstallPlanTool();
  const result = await tool.execute({ provider: "dnsx" });
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "success");

  // Whichever branch this host takes, the tool must not have executed a package
  // manager. Its only two outcomes are "already installed" and a consent block.
  const alreadyInstalled = /already installed/.test(envelope.output);
  const consentBlock = /=== CONSENT REQUIRED ===/.test(envelope.output);
  assert.ok(alreadyInstalled || consentBlock, `unexpected output: ${envelope.output}`);

  if (consentBlock) {
    assert.match(envelope.output, /does not install anything/);
    assert.match(envelope.output, /operator approval/i);
  }

  // No schema field can trigger execution: only a provider id is accepted.
  assert.deepEqual(Object.keys(tool.parameters.properties ?? {}), ["provider"]);
  assert.equal(tool.parameters.additionalProperties, false);
});

test("the install plan tool rejects an unknown provider with the known list", async () => {
  const tool = createProviderInstallPlanTool();
  const result = await tool.execute({ provider: "not-a-provider" });
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "invalid_arguments");
  assert.match(envelope.output, /unknown provider/);
  assert.match(envelope.output, /dnsx/);
});

test("an already-installed provider reports no install is needed", async () => {
  const rows = await providerReadinessReport();
  const installed = rows.find(row => row.state === "validated");
  if (!installed) return; // host has no validated provider; nothing to assert
  const tool = createProviderInstallPlanTool();
  const result = await tool.execute({ provider: installed.provider });
  const envelope = result as Exclude<typeof result, string>;
  assert.equal(envelope.status, "success");
  assert.match(envelope.output, /already installed/);
});
