import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import {
  executeReconCapability,
  resetBudgetLedgers,
  type ReconExecutionDeps,
} from "../src/security/runtime/reconExecutor";
import { capabilitiesFor, registeredCapabilities, resolveDriver } from "../src/security/providers/registry";
import type { BoundedProcessResult } from "../src/security/runtime/processRunner";

const NOW = new Date();
const engagement = createEngagement({ target: "example.edu", authorizedBy: "ENG-1" }, NOW);

test("the registry resolves both recon and Android capabilities", () => {
  const all = registeredCapabilities();
  assert.ok(all.includes("dns.resolve"), "recon capabilities must be registered");
  assert.ok(all.includes("http.probe"));
  assert.ok(all.includes("android.inventory"), "android capabilities must be registered");
  assert.ok(all.includes("android.manifest"));
  assert.ok(all.includes("android.signing"));
  assert.ok(all.includes("android.decompile"));

  assert.ok(capabilitiesFor("android").every(capability => capability.startsWith("android.")));
  assert.ok(capabilitiesFor("recon").includes("dns.resolve"));

  assert.equal(resolveDriver("dns.resolve")?.driver.id, "dnsx");
  assert.equal(resolveDriver("android.manifest")?.driver.id, "aapt2-manifest");
  assert.equal(resolveDriver("android.manifest")?.family, "android");
  assert.equal(resolveDriver("android.signing")?.requirement.tool, "apksigner");
  assert.equal(resolveDriver("nonexistent.capability"), undefined);
});

test("Android tool requirements carry the SDK environment demands", () => {
  const entry = resolveDriver("android.inventory");
  assert.ok(entry);
  assert.ok(entry!.requirement.requiredEnv?.includes("ANDROID_HOME"));
  assert.ok(entry!.requirement.sdkRelativePaths?.includes("aapt2"));
});

async function harness(stdoutText: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-android-e2e-"));
  const workspace = path.join(root, "engagement");
  await fs.mkdir(workspace, { recursive: true });
  // A real file: the executor refuses to analyse a path that does not exist.
  await fs.writeFile(path.join(workspace, "app.apk"), "PK\x03\x04placeholder", "latin1");
  const stdoutPath = path.join(root, "stdout.txt");
  const stderrPath = path.join(root, "stderr.txt");
  await fs.writeFile(stdoutPath, stdoutText, "utf8");
  await fs.writeFile(stderrPath, "", "utf8");
  const artifact = (file: string, text: string) => ({
    path: file,
    sha256: createHash("sha256").update(text).digest("hex"),
    sizeBytes: Buffer.byteLength(text),
    totalBytes: Buffer.byteLength(text),
    truncated: false,
  });
  const ledger = new BudgetLedger({
    requests: 5000, durationMs: 86_400_000, dataBytes: 1_073_741_824, concurrency: 10, targets: 1000,
  });
  const deps: ReconExecutionDeps = {
    loadEngagement: async () => engagement,
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool,
      executablePath: `/opt/fake/${requirement.executables[0]}`,
      executable: requirement.executables[0],
      env: { ANDROID_HOME: "/opt/android", JAVA_HOME: "/opt/java" },
      missingEnv: [],
      source: "sdk" as const,
      notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "2.20" }),
    planProviderInstall: (requirement) => ({
      tool: requirement.tool, packageManager: "sdkmanager" as const,
      argv: ["sdkmanager", "build-tools;36.0.0"], description: "install",
      estimatedBytes: null, requiresElevation: false,
      verify: { executable: requirement.executables[0], versionArgs: [...requirement.versionArgs] },
    }),
    runProcess: async (): Promise<BoundedProcessResult> => ({
      id: "run-1", status: "completed", exitCode: 0, signal: null,
      startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 3,
      stdout: artifact(stdoutPath, stdoutText), stderr: artifact(stderrPath, ""),
    }),
    resolveHost: async () => ["8.8.8.8"],
    ledgerFor: () => ledger,
    writeEvidence: async (_host, _payload, invocationId) => path.join(root, `${invocationId}.json`),
  };
  return { deps, ledger, root, workspace };
}

test("an Android capability executes end to end through the shared pipeline", async () => {
  resetBudgetLedgers();
  const xmltree = await fs.readFile(path.join(process.cwd(), "test", "fixtures", "android", "aapt2-xmltree.txt"), "utf8");
  const { deps, ledger, workspace } = await harness(xmltree);

  const result = await executeReconCapability({
    capability: "android.manifest",
    invocationId: "android-e2e-1",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, deps);

  assert.equal(result.status, "success", `expected success, got ${result.status}: ${JSON.stringify(result.diagnostics)}`);
  assert.equal(result.capability, "android.manifest");
  assert.equal(result.provider.id, "aapt2-manifest");
  assert.equal(result.provider.version, "2.20");

  const kinds = new Set(result.observations.map(item => item.kind));
  assert.ok(kinds.has("android_manifest"));
  assert.ok(kinds.has("android_component"));
  assert.ok(kinds.has("android_exported_component"));

  // The pipeline's guarantees apply unchanged to the Android family.
  assert.equal(result.artifacts.length, 2, "stdout and stderr artifacts must be retained");
  assert.ok(result.artifacts.every(item => /^[a-f0-9]{64}$/.test(item.sha256)));
  assert.ok(result.evidencePath, "evidence must be persisted");
  assert.equal(ledger.snapshot().consumed.requests, result.budget.actual.requests);
  assert.deepEqual(result.tool?.env, { ANDROID_HOME: "/opt/android", JAVA_HOME: "/opt/java" });
});

test("jadx receives one derived-output directory and salvages classes after a nonzero exit", async () => {
  resetBudgetLedgers();
  const classJson = await fs.readFile(path.join(process.cwd(), "test", "fixtures", "android", "jadx-class.json"), "utf8");
  const { deps, workspace, root } = await harness("ERROR - finished with errors, count: 98\n");
  const calls: string[][] = [];

  const result = await executeReconCapability({
    capability: "android.decompile",
    invocationId: "android-jadx-1",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, {
    ...deps,
    evidenceRoot: path.join(root, "artifacts"),
    runProcess: async (options): Promise<BoundedProcessResult> => {
      calls.push([...options.argv]);
      const outputIndex = options.argv.indexOf("--output-dir");
      assert.ok(outputIndex >= 0, "jadx argv must include an output directory");
      const outputDirectory = options.argv[outputIndex + 1];
      await fs.mkdir(path.join(outputDirectory, "sources", "androidx", "webkit"), { recursive: true });
      await fs.writeFile(path.join(outputDirectory, "sources", "androidx", "webkit", "PrerenderOperationCallback.json"), classJson);
      const stdoutText = "ERROR - finished with errors, count: 98\n";
      const stdoutPath = path.join(root, "jadx-stdout.txt");
      const stderrPath = path.join(root, "jadx-stderr.txt");
      await fs.writeFile(stdoutPath, stdoutText);
      await fs.writeFile(stderrPath, "");
      const output = (file: string, text: string) => ({
        path: file,
        sha256: createHash("sha256").update(text).digest("hex"),
        sizeBytes: Buffer.byteLength(text),
        totalBytes: Buffer.byteLength(text),
        truncated: false,
      });
      return {
        id: "jadx-run", status: "failed", exitCode: 3, signal: null,
        startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 5,
        stdout: output(stdoutPath, stdoutText), stderr: output(stderrPath, ""),
      };
    },
  });

  assert.equal(calls.length, 1, "the provider process must run once");
  assert.equal(result.status, "partial", JSON.stringify(result.diagnostics));
  assert.equal(result.provider.id, "jadx");
  assert.ok(result.observations.some(item => item.kind === "android_class"));
  assert.ok(result.observations.some(item => item.kind === "android_decompile_summary"));
  assert.ok(result.observations.some(item => item.kind === "android_decompile_partial"));
  assert.equal(result.diagnostics[0]?.code, "NONZERO_EXIT");
  assert.deepEqual(result.coverage.completed, [path.join(workspace, "app.apk")]);
});

test("apktool receives one derived-output directory and normalizes smali/resources", async () => {
  resetBudgetLedgers();
  const { deps, workspace, root } = await harness("");
  const calls: string[][] = [];
  const result = await executeReconCapability({
    capability: "android.smali-resources",
    invocationId: "android-apktool-1",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, {
    ...deps,
    evidenceRoot: path.join(root, "artifacts"),
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool,
      executablePath: "/opt/fake/apktool",
      executable: "apktool",
      env: {},
      missingEnv: [],
      source: "path" as const,
      notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "2.9.3" }),
    runProcess: async (options): Promise<BoundedProcessResult> => {
      calls.push([...options.argv]);
      const outputIndex = options.argv.indexOf("-o");
      assert.ok(outputIndex >= 0, "apktool argv must include an output directory");
      const outputDirectory = options.argv[outputIndex + 1];
      await fs.mkdir(path.join(outputDirectory, "smali", "com", "example"), { recursive: true });
      await fs.mkdir(path.join(outputDirectory, "res", "layout"), { recursive: true });
      const manifest = "<manifest package=\"com.example.app\"></manifest>";
      const smali = ".class public Lcom/example/Main;";
      const resource = "<layout/>";
      await fs.writeFile(path.join(outputDirectory, "AndroidManifest.xml"), manifest);
      await fs.writeFile(path.join(outputDirectory, "smali", "com", "example", "Main.smali"), smali);
      await fs.writeFile(path.join(outputDirectory, "res", "layout", "main.xml"), resource);
      const artifact = (file: string, text: string) => ({
        path: file,
        sha256: createHash("sha256").update(text).digest("hex"),
        sizeBytes: Buffer.byteLength(text),
        totalBytes: Buffer.byteLength(text),
        truncated: false,
      });
      return {
        id: "apktool-run", status: "completed", exitCode: 0, signal: null,
        startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 5,
        stdout: artifact(path.join(root, "apktool-stdout.txt"), ""),
        stderr: artifact(path.join(root, "apktool-stderr.txt"), ""),
      };
    },
  });

  assert.equal(calls.length, 1, "the provider process must run once");
  assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
  assert.equal(result.provider.id, "apktool");
  assert.ok(result.observations.some(item => item.kind === "android_smali_resources_summary"));
  const summary = result.observations.find(item => item.kind === "android_smali_resources_summary");
  assert.equal(summary?.attributes.smaliFiles, 1);
  assert.equal(summary?.attributes.resourceFiles, 1);
  assert.equal(summary?.attributes.manifestPackage, "com.example.app");
  const derived = result.artifacts.filter(item => item.kind === "provider-derived");
  assert.equal(derived.length, 3);
  assert.ok(derived.every(item => /^[a-f0-9]{64}$/.test(item.sha256)));
});

test("an Android capability rejects unknown arguments before spawning", async () => {
  const { deps, workspace } = await harness("");
  const result = await executeReconCapability({
    capability: "android.manifest",
    invocationId: "android-e2e-2",
    arguments: { apk: "app.apk", flags: "-d" },
    cwd: workspace,
  }, deps);
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "UNKNOWN_FIELD");
  assert.equal(result.diagnostics[0].path, "/flags");
});

test("a missing Android SDK reports an install plan rather than a crash", async () => {
  const { deps, workspace } = await harness("");
  const result = await executeReconCapability({
    capability: "android.manifest",
    invocationId: "android-e2e-3",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, {
    ...deps,
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool, executablePath: null, executable: requirement.executables[0],
      env: {}, missingEnv: ["ANDROID_HOME"], source: "not-found" as const,
      notes: ["no Android SDK located"],
    }),
    verifyProviderTool: async () => ({ state: "unavailable", reason: "missing environment: ANDROID_HOME" }),
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.diagnostics[0].code, "PROVIDER_UNAVAILABLE");
  assert.ok(result.installPlan, "an absent SDK must produce an install plan");
  assert.ok(result.installPlan!.argv || result.installPlan!.manualInstructions);
});

test("an empty Apktool tree is not evidence of success", async () => {
  resetBudgetLedgers();
  const { deps, workspace, root } = await harness("");
  // apktool exits nonzero AND writes nothing usable. A zero-count summary is
  // not a result: reporting "completed" here would be a false clean.
  const result = await executeReconCapability({
    capability: "android.smali-resources",
    invocationId: "android-apktool-empty",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, {
    ...deps,
    evidenceRoot: path.join(root, "artifacts"),
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool,
      executablePath: "/opt/fake/apktool",
      executable: "apktool",
      env: {},
      missingEnv: [],
      source: "path" as const,
      notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "2.9.3" }),
    runProcess: async (): Promise<BoundedProcessResult> => {
      const artifact = (file: string, text: string) => ({
        path: file,
        sha256: createHash("sha256").update(text).digest("hex"),
        sizeBytes: Buffer.byteLength(text),
        totalBytes: Buffer.byteLength(text),
        truncated: false,
      });
      return {
        id: "apktool-empty", status: "failed", exitCode: 1, signal: null,
        startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 5,
        stdout: artifact(path.join(root, "apktool-empty-stdout.txt"), ""),
        stderr: artifact(path.join(root, "apktool-empty-stderr.txt"), "brut.directory.exception: could not decode resources"),
      };
    },
  });

  assert.equal(
    result.observations.length,
    0,
    `an empty tree must produce no observations, saw ${JSON.stringify(result.observations.map(item => item.kind))}`,
  );
  assert.equal(result.status, "failed", "a nonzero exit with no usable output is a failure, not a partial success");
  assert.deepEqual(result.coverage.completed, [], "an empty tree must never mark the artifact completed");
  assert.deepEqual(result.coverage.unresolved, [path.join(workspace, "app.apk")]);
  assert.equal(result.diagnostics[0]?.code, "NONZERO_EXIT");
});

test("a partial Apktool tree is reported as partial with completed coverage", async () => {
  resetBudgetLedgers();
  const { deps, workspace, root } = await harness("");
  const result = await executeReconCapability({
    capability: "android.smali-resources",
    invocationId: "android-apktool-partial",
    arguments: { apk: "app.apk" },
    cwd: workspace,
  }, {
    ...deps,
    evidenceRoot: path.join(root, "artifacts"),
    resolveProviderTool: (requirement) => ({
      tool: requirement.tool,
      executablePath: "/opt/fake/apktool",
      executable: "apktool",
      env: {},
      missingEnv: [],
      source: "path" as const,
      notes: [],
    }),
    verifyProviderTool: async () => ({ state: "validated", version: "2.9.3" }),
    runProcess: async (options): Promise<BoundedProcessResult> => {
      // Partial decode: manifest and one smali file survive, resources failed.
      const outputIndex = options.argv.indexOf("-o");
      const outputDirectory = options.argv[outputIndex + 1];
      await fs.mkdir(path.join(outputDirectory, "smali", "com", "example"), { recursive: true });
      await fs.writeFile(path.join(outputDirectory, "AndroidManifest.xml"), "<manifest package=\"com.example.app\"></manifest>");
      await fs.writeFile(path.join(outputDirectory, "smali", "com", "example", "Main.smali"), ".class public Lcom/example/Main;");
      const artifact = (file: string, text: string) => ({
        path: file,
        sha256: createHash("sha256").update(text).digest("hex"),
        sizeBytes: Buffer.byteLength(text),
        totalBytes: Buffer.byteLength(text),
        truncated: false,
      });
      return {
        id: "apktool-partial", status: "failed", exitCode: 1, signal: null,
        startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), durationMs: 5,
        stdout: artifact(path.join(root, "apktool-partial-stdout.txt"), ""),
        stderr: artifact(path.join(root, "apktool-partial-stderr.txt"), "brut.androlib.AndrolibException: could not decode resources"),
      };
    },
  });

  assert.ok(result.observations.length > 0, "a partial tree must still yield observations");
  assert.equal(result.status, "partial", "nonzero exit with usable output is partial");
  assert.deepEqual(result.coverage.completed, [path.join(workspace, "app.apk")]);
  assert.equal(result.diagnostics[0]?.code, "NONZERO_EXIT");
});
