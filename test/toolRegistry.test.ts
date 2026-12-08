import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  availablePackageManagers,
  checkToolVersion,
  detectHost,
  findAndroidBuildTools,
  findAndroidSdkHome,
  findJavaHome,
  findOnPath,
  planInstall,
  resolveTool,
  type ToolRequirement,
} from "../src/security/providers/toolRegistry";

const has = (executable: string) => findOnPath([executable]) !== null;

test("host detection reports a usable per-user install location", () => {
  const host = detectHost();
  assert.equal(host.platform, process.platform);
  assert.ok(path.isAbsolute(host.userBinDir));
  assert.equal(host.canInstallWithoutElevation, true);
});

test("tool resolution never throws for an absent tool", () => {
  const requirement: ToolRequirement = {
    tool: "definitely-absent-tool",
    executables: ["morpheus-no-such-binary-xyz"],
    versionArgs: ["--version"],
    description: "fixture",
  };
  const resolved = resolveTool(requirement);
  assert.equal(resolved.executablePath, null);
  assert.equal(resolved.source, "not-found");
  assert.equal(resolved.executable, "morpheus-no-such-binary-xyz");
  assert.ok(resolved.notes.some(note => /not found/.test(note)));
});

test("SDK-relative resolution finds Android build-tools binaries", { skip: !findAndroidSdkHome() && "no Android SDK on this host" }, () => {
  const sdk = findAndroidSdkHome();
  assert.ok(sdk);
  const buildTools = findAndroidBuildTools(sdk!);
  assert.ok(buildTools, "a build-tools directory should exist");
  assert.ok(fs.existsSync(path.join(buildTools!, "aapt2")));

  const resolved = resolveTool({
    tool: "aapt2",
    executables: ["aapt2"],
    versionArgs: ["version"],
    sdkRelativePaths: ["aapt2"],
    sdkRootEnv: ["ANDROID_HOME"],
    description: "Android asset packaging",
  });
  assert.equal(resolved.source, "sdk");
  assert.ok(resolved.executablePath?.endsWith("aapt2"));
  assert.equal(resolved.env.ANDROID_HOME, sdk);
});

test("build-tools selection is numeric, not lexicographic", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sdk-fixture-"));
  try {
    for (const version of ["9.0.0", "34.0.0", "100.0.0", "35.0.0"]) {
      fs.mkdirSync(path.join(root, "build-tools", version), { recursive: true });
    }
    assert.equal(path.basename(findAndroidBuildTools(root)!), "100.0.0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a missing environment variable makes the tool unavailable, not validated", async () => {
  const resolved = resolveTool({
    tool: "fixture-java-tool",
    executables: [process.execPath.replace(/.*\//, "")],
    versionArgs: ["--version"],
    requiredEnv: ["MORPHEUS_FIXTURE_ABSENT_ENV"],
    description: "fixture",
  });
  const check = await checkToolVersion(resolved, ["--version"], /v(\d+\.\d+\.\d+)/);
  assert.equal(check.state, "unavailable");
  assert.match(check.reason ?? "", /MORPHEUS_FIXTURE_ABSENT_ENV/);
});

test("version checks validate a real binary and reject a name collision", async () => {
  const nodePath = findOnPath([path.basename(process.execPath)]);
  assert.ok(nodePath);
  const resolved = {
    tool: "node", executablePath: nodePath!, executable: "node",
    env: {}, missingEnv: [], source: "path" as const, notes: [],
  };

  const ok = await checkToolVersion(resolved, ["--version"], /v?(\d+\.\d+\.\d+)/);
  assert.equal(ok.state, "validated");
  assert.match(ok.version ?? "", /^\d+\.\d+\.\d+$/);

  const collision = await checkToolVersion(resolved, ["--version"], /projectdiscovery\.io/);
  assert.equal(collision.state, "wrong-binary");
  assert.match(collision.reason ?? "", /different program/);
});

test("install plans target a real package manager when one exists", () => {
  const host = detectHost();
  const managers = availablePackageManagers();
  assert.ok(Array.isArray(managers));

  const plan = planInstall({
    tool: "fixture",
    executables: ["fixture"],
    versionArgs: ["--version"],
    packages: { brew: "fixture", apt: "fixture", choco: "fixture" },
    description: "fixture",
    estimatedBytes: 1024,
  }, host);
  if (managers.includes("brew") || managers.includes("apt") || managers.includes("choco") || managers.includes("dnf")) {
    assert.ok(plan.argv, "a package manager is present, so a command must be produced");
    assert.ok(plan.packageManager);
    assert.ok(plan.argv!.length >= 3);
    assert.equal(plan.requiresElevation, plan.argv![0] === "sudo");
  } else {
    assert.equal(plan.argv, null);
  }
});

test("an install plan falls back to manual instructions without inventing commands", () => {
  const plan = planInstall({
    tool: "fixture",
    executables: ["fixture"],
    versionArgs: ["--version"],
    description: "fixture",
    manual: { linux: "Download the tarball and place fixture on PATH." },
  }, { platform: "linux", arch: "x64", userBinDir: "/home/x/.local/bin", systemBinDir: "/usr/local/bin", canInstallWithoutElevation: true });
  if (plan.argv === null) {
    assert.ok(plan.manualInstructions && plan.manualInstructions.length > 0);
  }
  assert.ok(plan.verify);
});

test("java discovery does not depend on the operator shell profile", () => {
  const found = findJavaHome();
  if (found) {
    assert.ok(fs.existsSync(path.join(found, "bin", "java")));
  } else {
    assert.equal(has("java"), false, "java is on PATH but JAVA_HOME was not derived");
  }
});

test("per-user pip installs are discoverable without a shell profile", () => {
  // `pip install --user` writes to ~/Library/Python/<X.Y>/bin on macOS and
  // ~/.local/bin on Linux. Neither is on a non-login PATH, so a tool that is
  // genuinely installed resolved as NOT-FOUND until this was fixed.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "morpheus-home-"));
  const pythonBin = path.join(home, "Library", "Python", "3.11", "bin");
  fs.mkdirSync(pythonBin, { recursive: true });
  const tool = path.join(pythonBin, "fixture-pip-tool");
  fs.writeFileSync(tool, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(tool, 0o755);

  const found = findOnPath(["fixture-pip-tool"], { HOME: home, PATH: "" });
  assert.equal(found, tool, "a per-user pip install must be discovered");

  // ~/.local/bin is the Linux counterpart and must also be searched.
  const localBin = path.join(home, ".local", "bin");
  fs.mkdirSync(localBin, { recursive: true });
  const localTool = path.join(localBin, "fixture-local-tool");
  fs.writeFileSync(localTool, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(localTool, 0o755);
  assert.equal(findOnPath(["fixture-local-tool"], { HOME: home, PATH: "" }), localTool);

  // A tool that is genuinely absent still resolves to nothing.
  assert.equal(findOnPath(["fixture-absent-tool"], { HOME: home, PATH: "" }), null);

  fs.rmSync(home, { recursive: true, force: true });
});
