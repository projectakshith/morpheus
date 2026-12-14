import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { readFile } from "../src/tools/read";
import { writeFile } from "../src/tools/write";
import { editFile } from "../src/tools/edit";
import { executeBash } from "../src/tools/bash";
import { truncateOutput } from "../src/tools/construct";
import { listDir } from "../src/tools/list";
import { grepCode } from "../src/tools/grep";
import { recordFinding, createFindingTool } from "../src/tools/finding";
import { createHash } from "node:crypto";
import { commitFileSnapshot } from "../src/utils/atomicFile";

test("Tools: write_file and read_file", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-test-"));
  const targetFile = path.join(tmpDir, "sub", "test.txt");

  await t.test("write_file creates nested dirs and writes content", async () => {
    const res = await writeFile({
      filePath: targetFile,
      content: "line one\nline two\nline three",
    });
    assert.match(res.output, /Successfully wrote/);
    assert.equal(res.metadata?.changed, true);
    const revision = (await readFile({ filePath: targetFile })).metadata?.revision as string;
    const repeated = await writeFile({ filePath: targetFile, content: "line one\nline two\nline three", expectedHash: revision });
    assert.equal(repeated.metadata?.changed, false, "same-content overwrites are not workspace progress");
  });

  await t.test("read_file returns numbered lines", async () => {
    const res = await readFile({ filePath: targetFile });
    assert.match(res.output, /1: line one/);
    assert.match(res.output, /2: line two/);
    assert.match(res.output, /3: line three/);
    assert.match(res.output, /File revision sha256:/);
  });

  await t.test("read_file revision hashes the raw file bytes", async () => {
    const bytes = Buffer.from([0x61, 0xff, 0x62]);
    await fs.writeFile(targetFile, bytes);
    const res = await readFile({ filePath: targetFile });
    assert.equal(res.metadata?.revision, createHash("sha256").update(bytes).digest("hex"));
  });

  await t.test("overwrite rejects empty and prefix revisions", async () => {
    await fs.writeFile(targetFile, "current\n");
    await assert.rejects(writeFile({ filePath: targetFile, content: "bad\n", expectedHash: "" }), /full 64-character SHA-256/);
    await assert.rejects(writeFile({ filePath: targetFile, content: "bad\n", expectedHash: "a" }), /full 64-character SHA-256/);
    assert.equal(await fs.readFile(targetFile, "utf8"), "current\n");
  });

  await t.test("overwrite rejects a stale read and preserves the user's save", async () => {
    await fs.writeFile(targetFile, "agent saw this\n");
    const revision = (await readFile({ filePath: targetFile })).metadata?.revision as string;
    await fs.writeFile(targetFile, "user saved this\n");
    await assert.rejects(writeFile({ filePath: targetFile, content: "agent overwrite\n", expectedHash: revision }), /Stale write rejected/);
    assert.equal(await fs.readFile(targetFile, "utf8"), "user saved this\n");
  });

  await t.test("read_file defaults to a focused page and supports explicit paging", async () => {
    const manyLines = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`).join("\n");
    await fs.writeFile(targetFile, manyLines, "utf-8");
    const firstPage = await readFile({ filePath: targetFile });
    assert.match(firstPage.output, /1: line 1/);
    assert.match(firstPage.output, /160: line 160/);
    assert.doesNotMatch(firstPage.output, /161: line 161/);
    assert.match(firstPage.output, /Use offset=161 to read more/);

    const nextPage = await readFile({ filePath: targetFile, offset: 161, limit: 40 });
    assert.match(nextPage.output, /161: line 161/);
    assert.match(nextPage.output, /200: line 200/);
    assert.doesNotMatch(nextPage.output, /201: line 201/);
  });

  await t.test("read_file adapts its output cap to the remaining context budget", async () => {
    const manyLines = Array.from({ length: 800 }, (_, i) => `line ${i + 1} ${"x".repeat(40)}`).join("\n");
    await fs.writeFile(targetFile, manyLines, "utf-8");
    const constrained = await readFile({ filePath: targetFile, limit: 800 }, tmpDir, 1024);
    assert.match(constrained.output, /TRUNCATED/);
    assert.match(constrained.output, /Use grep or read_file/);
    assert.doesNotMatch(constrained.output, /line 400 /, "middle content is not sent when the adaptive byte cap is reached");
  });

  await t.test("read_file fuzzy suggests closest file on miss", async () => {
    await assert.rejects(
      async () => {
        await readFile({ filePath: path.join(tmpDir, "sub", "tst.txt") });
      },
      /Did you mean one of these/
    );
  });

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("atomic file commits reject a concurrent stale snapshot", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-atomic-"));
  const target = path.join(tmpDir, "shared.txt");
  await fs.writeFile(target, "base\n");
  const hash = createHash("sha256").update("base\n").digest("hex");
  const outcomes = await Promise.allSettled([
    commitFileSnapshot(target, "first\n", hash),
    commitFileSnapshot(target, "second\n", hash),
  ]);
  assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = outcomes.find((result) => result.status === "rejected");
  assert.match(String(rejected?.status === "rejected" ? rejected.reason : ""), /changed since it was read/);
  assert.ok(["first\n", "second\n"].includes(await fs.readFile(target, "utf8")));
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("atomic file commits reject a path created after an absence snapshot", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-atomic-absent-"));
  const target = path.join(tmpDir, "appeared.txt");
  await fs.writeFile(target, "user-created\n");
  await assert.rejects(commitFileSnapshot(target, "agent-created\n", null), /changed since it was read/);
  assert.equal(await fs.readFile(target, "utf8"), "user-created\n");
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Tools: edit_file uses exact literal matching", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-edit-"));
  const targetFile = path.join(tmpDir, "code.ts");

  await fs.writeFile(
    targetFile,
    "function hello() {\n  const greeting = 'hi';\n  return greeting;\n}\n",
    "utf-8"
  );

  await t.test("exact string replacement", async () => {
    const revision = (await readFile({ filePath: targetFile })).metadata?.revision as string;
    const res = await editFile({
      filePath: targetFile,
      oldString: "const greeting = 'hi';",
      newString: "const greeting = 'hello world';",
      expectedHash: revision,
    });
    assert.match(res.output, /Successfully applied edits/);

    const updated = await fs.readFile(targetFile, "utf-8");
    assert.match(updated, /const greeting = 'hello world';/);
  });

  await t.test("rejects a similar but absent anchor without changing the file", async () => {
    const before = await fs.readFile(targetFile, "utf-8");
    const revision = (await readFile({ filePath: targetFile })).metadata?.revision as string;
    await assert.rejects(editFile({
      filePath: targetFile,
      oldString: "  return greetng;",
      newString: "  return greeting.toUpperCase();",
      expectedHash: revision,
    }), /oldString not found/);
    assert.equal(await fs.readFile(targetFile, "utf-8"), before);
  });

  await t.test("replacement tokens are inserted literally", async () => {
    const revision = (await readFile({ filePath: targetFile })).metadata?.revision as string;
    const res = await editFile({
      filePath: targetFile,
      oldString: "const greeting = 'hello world';",
      newString: "const greeting = '$& $$ $` $\u0027';",
      expectedHash: revision,
    });
    assert.match(res.output, /Successfully applied edits/);
    assert.match(await fs.readFile(targetFile, "utf-8"), /const greeting = '\$& \$\$ \$` \$\u0027';/);
  });

  await t.test("atomic hash verification rejects stale target", async () => {
    await assert.rejects(
      async () => {
        await editFile({
          filePath: targetFile,
          oldString: "const greeting = 'hello world';",
          newString: "const greeting = 'hi';",
          expectedHash: "deadbeef00000000000000000000000000000000000000000000000000000000",
        });
      },
      /Stale edit rejected/
    );
  });

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Tools: construct truncation spillover", async () => {
  const longOutput = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n");
  const res = await truncateOutput(longOutput, { maxLines: 50 });

  assert.equal(res.truncated, true);
  assert.match(res.content, /\[TRUNCATED\]/);
  assert.match(res.content, /model has not seen this content/);
  assert.ok(res.outputPath);

  const diskContent = await fs.readFile(res.outputPath, "utf-8");
  assert.equal(diskContent.split("\n").length, 3000);
});

test("Tool output limits can be set per tool", async () => {
  const output = "x".repeat(20 * 1024);
  const grep = await truncateOutput(output, { toolName: "grep_code" });
  const read = await truncateOutput(output, { toolName: "read_file" });
  assert.equal(grep.truncated, true);
  assert.equal(read.truncated, true, "read output is capped at 16 KiB");
});

test("Tools: bash execution", async () => {
  const res = await executeBash({ command: "echo 'morpheus test'" });
  assert.equal(res.output.trim(), "morpheus test");
});

test("bash keeps bounded full output in the spill and redacts before persistence", async () => {
  const fs = await import("node:fs/promises");
  const result = await executeBash({
    command: `python3 -c 'import sys; sys.stdout.write("A"*40000 + "MIDDLE_MARKER\\nTOKEN=syntheticsecret\\n" + "B"*40000)'`,
  });
  assert.equal(result.status, "success");
  assert.equal(result.metadata?.captureTruncated, false);
  assert.equal(result.metadata?.captureLimitBytes, 16 * 1024 * 1024);
  assert.equal(typeof result.metadata?.outputPath, "string");
  const outputPath = String(result.metadata?.outputPath);
  const spill = await fs.readFile(outputPath, "utf8");
  assert.match(spill, /MIDDLE_MARKER/);
  assert.match(spill, /TOKEN=\[REDACTED\]/);
  assert.doesNotMatch(spill, /syntheticsecret/);
  await fs.rm(outputPath, { force: true });
});

test("Tools: listDir tree traversal", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-list-"));
  await fs.mkdir(path.join(tmpDir, "src", "nested"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "src", "index.ts"), "export const a = 1;");
  await fs.writeFile(path.join(tmpDir, "src", "nested", "child.ts"), "export const b = 2;");
  await fs.mkdir(path.join(tmpDir, "node_modules", "pkg"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "node_modules", "pkg", "index.js"), "module.exports = {}");

  await t.test("lists directory tree up to maxDepth and excludes node_modules", async () => {
    const res = await listDir({ dirPath: tmpDir, depth: 3 }, tmpDir);
    assert.match(res.output, /src\//);
    assert.match(res.output, /index\.ts/);
    assert.match(res.output, /nested\//);
    assert.match(res.output, /child\.ts/);
    assert.equal(res.output.includes("node_modules"), false);
  });
  await t.test("starts with a single level when depth is omitted", async () => {
    const res = await listDir({}, tmpDir);
    assert.match(res.output, /src\//);
    assert.doesNotMatch(res.output, /index\.ts|nested\//);
  });

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Tools: listDir caps wide tree results and points to the captured output", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-wide-list-"));
  await Promise.all(Array.from({ length: 300 }, (_, i) =>
    fs.writeFile(path.join(tmpDir, `file-${String(i).padStart(3, "0")}.txt`), "x")
  ));
  const result = await listDir({ dirPath: tmpDir, depth: 1 }, tmpDir);
  assert.match(result.output, /\[TRUNCATED\]/);
  assert.match(result.output, /model has not seen this content/);
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Tools: grepCode search", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-grep-"));
  await fs.mkdir(path.join(tmpDir, "sub"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "sub", "auth.ts"), "export function verifySessionToken(token: string) {\n  return token === 'secret';\n}\n");
  await fs.writeFile(path.join(tmpDir, "sub", "other.ts"), "export function other() {}\n");

  await t.test("finds matching lines with line numbers", async () => {
    const res = await grepCode({ pattern: "verifySessionToken", searchPath: tmpDir }, tmpDir);
    assert.match(res.output, /auth\.ts/);
    assert.match(res.output, /1: export function verifySessionToken/);
  });

  await t.test("returns no matches message when not found", async () => {
    const res = await grepCode({ pattern: "nonExistentSymbolXYZ", searchPath: tmpDir }, tmpDir);
    assert.match(res.output, /No matches found/);
  });

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("grepCode reports hidden and generated exclusions in coverage", async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-grep-coverage-"));
  await fs.mkdir(path.join(tmpDir, ".private"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, ".private", "hidden.ts"), "needle\n");
  await fs.writeFile(path.join(tmpDir, "bundle.min.js"), "needle\n");
  await fs.writeFile(path.join(tmpDir, "visible.ts"), "other\n");

  try {
    const result = await grepCode({ pattern: "needle", searchPath: tmpDir, includeDocs: true }, tmpDir);
    assert.match(result.output, /No matches found/);
    assert.match(result.output, /hidden directories/);
    assert.match(result.output, /binary or generated assets/);
    assert.match(result.output, /complete=false/);
    assert.deepEqual(result.metadata?.excluded, {
      "hidden directories": 1,
      "binary or generated assets": 1,
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("Tools: record_finding", async (t) => {
  const findings: { topic: string; takeaway: string; severity?: string; endpoint?: string }[] = [];
  const tool = createFindingTool((f) => findings.push(f));

  await t.test("records valid finding", async () => {
    const res = await tool.execute({ topic: "auth", takeaway: "uses JWT tokens in Authorization header" });
    assert.match(String(res), /Recorded finding \[auth\]/);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].topic, "auth");
    assert.equal(findings[0].takeaway, "uses JWT tokens in Authorization header");
  });

  await t.test("records severity and endpoint", async () => {
    const res = await tool.execute({
      topic: "idor-invoices",
      takeaway: "one record reachable across accounts",
      severity: "HIGH",
      endpoint: "/api/invoices/101",
    });
    assert.match(String(res), /HIGH · \/api\/invoices\/101/);
    assert.equal(findings[1].severity, "high");
    assert.equal(findings[1].endpoint, "/api/invoices/101");
  });

  await t.test("rejects missing topic or takeaway", async () => {
    const res = await tool.execute({ topic: "", takeaway: "test" });
    assert.match(String(res), /Error: Both 'topic' and 'takeaway' are required/);
  });

  await t.test("does not claim persistence without a handler", async () => {
    const result = recordFinding({ topic: "auth", takeaway: "a fact" });
    assert.match(result, /Error: No session persistence handler/);
  });
});

test("Write tools do not redirect a missing target into a sibling workspace", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-write-target-"));
  const project = path.join(root, "project");
  const sibling = path.join(root, "sibling");
  await fs.mkdir(project);
  await fs.mkdir(sibling);
  await fs.writeFile(path.join(sibling, "same.txt"), "original");
  try {
    const { createWriteTool } = await import("../src/tools/write");
    const { createEditTool } = await import("../src/tools/edit");
    const edited = await createEditTool(project).execute({ filePath: "same.txt", oldString: "original", newString: "changed" });
    assert.match(typeof edited === "string" ? edited : edited.output, /File not found/);
    await createWriteTool(project).execute({ filePath: "same.txt", content: "new" });
    assert.equal(await fs.readFile(path.join(project, "same.txt"), "utf8"), "new");
    assert.equal(await fs.readFile(path.join(sibling, "same.txt"), "utf8"), "original");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
