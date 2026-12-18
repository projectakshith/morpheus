import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createEngagement } from "../src/core/engagement";
import { BudgetLedger } from "../src/security/runtime/budgetLedger";
import { executeReconCapability, resetBudgetLedgers, type ReconExecutionDeps } from "../src/security/runtime/reconExecutor";
import {
  chromiumDriver,
  extractDomTitle,
  extractScriptSrcs,
} from "../src/security/providers/browserDrivers";
import { findOnPath } from "../src/security/providers/toolRegistry";
import { resolveDriver } from "../src/security/providers/registry";
import type { DriverBuildContext } from "../src/security/providers/types";

const NOW = new Date();

const DOM = `<!DOCTYPE html><html><head><title>  Example &amp; Co </title><base href="https://example.edu/app/"></head>
<body>
<a href="/api/me?expand=roles">me</a>
<a href="/dashboard">dash</a>
<form><input name="q"><select name="sort"></select></form>
<script src="/static/app.js"></script>
<script src="https://cdn.example.edu/lib.js"></script>
</body></html>`;

const CTX: DriverBuildContext = {
  workspaceRoot: "/tmp/ws",
  outputRoot: "/tmp/ws/out/inv-1/derived",
};

test("browser.render is registered as a chromium-family external capability", () => {
  const entry = resolveDriver("browser.render");
  assert.ok(entry);
  assert.equal(entry!.driver.id, "chromium");
  assert.equal(entry!.family, "browser");
  assert.equal(entry!.driver.native, undefined, "external binary driver");
  assert.ok(entry!.requirement.executables.includes("chromium"));
  assert.ok(entry!.requirement.executables.some(name => name.includes("Google Chrome.app")));
  assert.equal(
    entry!.requirement.executables.some(name => name.startsWith("Arc.app")),
    false,
    "Arc is excluded: probed to hang on headless --dump-dom",
  );
});

test("findOnPath searches /Applications on darwin (bundle-relative names)", () => {
  if (process.platform !== "darwin") return;
  const found = findOnPath(["Arc.app/Contents/MacOS/Arc"]);
  assert.equal(found, "/Applications/Arc.app/Contents/MacOS/Arc");
});

test("build emits headless dump-dom argv with a throwaway profile under outputRoot", () => {
  const invocation = chromiumDriver.build({ url: "https://example.edu/app" }, CTX);
  assert.equal(invocation.argv[0], "--headless");
  assert.ok(invocation.argv.includes("--disable-gpu"));
  assert.ok(invocation.argv.includes("--dump-dom"));
  assert.ok(invocation.argv.some(a => a === `--user-data-dir=${path.join(CTX.outputRoot!, "chromium-profile")}`));
  assert.ok(invocation.argv.includes("--window-size=1280,800"));
  assert.equal(invocation.argv[invocation.argv.length - 1], "https://example.edu/app");
  assert.deepEqual(invocation.targets, ["https://example.edu/app"]);
  assert.equal(invocation.requests, 1);
});

test("build validates url and windowSize", () => {
  assert.throws(() => chromiumDriver.build({ url: "ftp://example.edu/x" }, CTX), /only allows http/);
  assert.throws(() => chromiumDriver.build({ url: "https://user:pass@example.edu/x" }, CTX), /must not embed credentials/);
  assert.throws(() => chromiumDriver.build({ url: "https://example.edu/", windowSize: "big" }, CTX), /windowSize must look like/);
  const sized = chromiumDriver.build({ url: "https://example.edu/", windowSize: "800x600" }, CTX);
  assert.ok(sized.argv.includes("--window-size=800,600"));
});

test("screenshot mode writes into outputRoot and declares writesFiles", () => {
  const invocation = chromiumDriver.build({ url: "https://example.edu/", screenshot: true }, CTX);
  assert.equal(invocation.writesFiles, true);
  assert.ok(invocation.argv.some(a => a === `--screenshot=${path.join(CTX.outputRoot!, "screenshot.png")}`));
  assert.throws(
    () => chromiumDriver.build({ url: "https://example.edu/", screenshot: true }, { workspaceRoot: "/tmp/ws" }),
    /screenshot requires an invocation output directory/,
  );
});

test("egress proxy is re-joined to Chromium's --proxy-server=<url> spelling", () => {
  const ctx: DriverBuildContext = {
    ...CTX,
    egress: { proxyArgv: ["--proxy-server", "socks5://127.0.0.1:1080"] } as unknown as DriverBuildContext["egress"],
  };
  const invocation = chromiumDriver.build({ url: "https://example.edu/" }, ctx);
  assert.ok(invocation.argv.includes("--proxy-server=socks5://127.0.0.1:1080"));
  assert.equal(invocation.argv.includes("socks5://127.0.0.1:1080"), false, "value must not be a bare separate argv entry");
});

test("parse reduces rendered DOM to title/endpoints/form fields/script srcs", async () => {
  assert.equal(extractDomTitle(DOM), "Example & Co");
  assert.deepEqual(extractScriptSrcs(DOM), ["/static/app.js", "https://cdn.example.edu/lib.js"]);
  const result = await chromiumDriver.parse(DOM, {});
  assert.equal(result.malformed, 0);
  const attrs = result.observations[0].attributes;
  assert.equal(attrs.title, "Example & Co");
  assert.equal(attrs.baseHref, "https://example.edu/app/");
  assert.deepEqual(attrs.queryParams, ["expand"]);
  assert.deepEqual(attrs.formFields, ["q", "sort"]);
  assert.equal((attrs.scriptSrcs as string[]).length, 2);
  const empty = await chromiumDriver.parse("", {});
  assert.equal(empty.observations.length, 0);
});

test("executor runs browser.render end to end against a fake chromium binary", async () => {
  resetBudgetLedgers();
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-fakechromium-"));
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo "Chromium 120.0.6099.71"; exit 0; fi',
    "printf '%s\\n' '<html><head><title>Fake Render</title></head><body><a href=\"/api/me?expand=1\">me</a><form><input name=\"q\"></form></body></html>'",
    "",
  ].join("\n");
  const fakeBin = path.join(binDir, "chromium");
  await fs.writeFile(fakeBin, script);
  await fs.chmod(fakeBin, 0o755);

  const oldPath = process.env.PATH ?? "";
  process.env.PATH = `${binDir}:${oldPath}`;
  try {
    const engagement = createEngagement({
      target: "example.edu",
      authorizedBy: "ENG-1",
      allowedHosts: ["example.edu"],
      allowPrivateTargets: true,
      maxTotalRequests: 5000,
    }, NOW);
    const deps: ReconExecutionDeps = {
      loadEngagement: async () => engagement,
      ledgerFor: () => new BudgetLedger({
        requests: 5000, durationMs: 60_000, dataBytes: 1_000_000, concurrency: 4, targets: 10,
      }),
      writeEvidence: async (_host, _payload, invocationId) => `/tmp/${invocationId}.json`,
    };
    const result = await executeReconCapability({
      capability: "browser.render",
      invocationId: "browser-1",
      arguments: { url: "https://example.edu/app" },
      cwd: process.cwd(),
    }, deps);
    assert.equal(result.status, "success", JSON.stringify(result.diagnostics));
    assert.equal(result.observations[0]?.kind, "browser_dom");
    assert.equal(result.observations[0]?.attributes.title, "Fake Render");
    assert.deepEqual(result.observations[0]?.attributes.queryParams, ["expand"]);
    assert.deepEqual(result.observations[0]?.attributes.formFields, ["q"]);
  } finally {
    process.env.PATH = oldPath;
    await fs.rm(binDir, { recursive: true, force: true });
  }
});
