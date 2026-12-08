import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runBoundedProcess } from "../src/security/runtime/processRunner";

async function workspace(run: (root: string) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-runner-"));
  try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test("runner preserves stdout and stderr artifacts with hashes", async () => {
  await workspace(async root => {
    const result = await runBoundedProcess({
      executable: process.execPath,
      argv: ["-e", "process.stdout.write('one\\ntwo\\n');process.stderr.write('warn\\n')"],
      artifactDirectory: root,
      timeoutMs: 5_000,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
    assert.equal(result.status, "completed");
    assert.equal(result.exitCode, 0);
    assert.equal(await fs.readFile(result.stdout.path, "utf8"), "one\ntwo\n");
    assert.equal(await fs.readFile(result.stderr.path, "utf8"), "warn\n");
    assert.match(result.stdout.sha256, /^[a-f0-9]{64}$/);
    assert.equal(result.stdout.truncated, false);
  });
});

test("runner times out, terminates the process, and retains partial output", async () => {
  await workspace(async root => {
    const result = await runBoundedProcess({
      executable: process.execPath,
      argv: ["-e", "process.stdout.write('partial\\n');setInterval(()=>{},1000)"],
      artifactDirectory: root,
      timeoutMs: 100,
      killGraceMs: 50,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
    });
    assert.equal(result.status, "timed_out");
    assert.equal(await fs.readFile(result.stdout.path, "utf8"), "partial\n");
  });
});

test("runner caps artifact bytes without buffering unbounded output", async () => {
  await workspace(async root => {
    const result = await runBoundedProcess({
      executable: process.execPath,
      argv: ["-e", "process.stdout.write('x'.repeat(10000))"],
      artifactDirectory: root,
      timeoutMs: 5_000,
      maxStdoutBytes: 128,
      maxStderrBytes: 128,
    });
    assert.equal(result.status, "completed");
    assert.equal(result.stdout.sizeBytes, 128);
    assert.equal(result.stdout.truncated, true);
  });
});

test("runner strips ambient proxy routes before spawning providers", async () => {
  await workspace(async root => {
    const result = await runBoundedProcess({
      executable: process.execPath,
      argv: ["-e", "process.stdout.write(JSON.stringify({HTTP_PROXY:process.env.HTTP_PROXY,https_proxy:process.env.https_proxy,ALL_PROXY:process.env.ALL_PROXY,NO_PROXY:process.env.NO_PROXY,KEEP:process.env.KEEP}))"],
      artifactDirectory: root,
      timeoutMs: 5_000,
      maxStdoutBytes: 1024,
      maxStderrBytes: 1024,
      env: {
        HTTP_PROXY: "http://ambient.invalid:8080",
        https_proxy: "http://ambient.invalid:8080",
        ALL_PROXY: "socks5://ambient.invalid:1080",
        NO_PROXY: "localhost",
        KEEP: "retained",
      },
    });

    assert.equal(result.status, "completed");
    assert.deepEqual(JSON.parse(await fs.readFile(result.stdout.path, "utf8")), { KEEP: "retained" });
  });
});

test("runner supports cancellation and reports missing executables", async () => {
  await workspace(async root => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const cancelled = await runBoundedProcess({
      executable: process.execPath,
      argv: ["-e", "setInterval(()=>{},1000)"],
      artifactDirectory: root,
      timeoutMs: 5_000,
      maxStdoutBytes: 128,
      maxStderrBytes: 128,
      signal: controller.signal,
    });
    assert.equal(cancelled.status, "cancelled");

    const missing = await runBoundedProcess({
      executable: "morpheus-definitely-missing-executable",
      argv: [], artifactDirectory: root, timeoutMs: 1_000,
      maxStdoutBytes: 128, maxStderrBytes: 128,
    });
    assert.equal(missing.status, "unavailable");
    assert.match(missing.error ?? "", /ENOENT|missing/i);
  });
});
