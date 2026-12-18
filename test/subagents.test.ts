import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createTools } from "../src/tools/index";
import { createDelegateTasksTool, createSubagentRunnerOptions, resolveSubagentOptions } from "../src/core/subagents";
import type { AgentRunResult } from "../src/core/types";

test("scoped implementation workers can edit only allowlisted files without fuzzy path fallback", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-subagent-") );
  await fs.writeFile(path.join(cwd, "allowed.ts"), "export const value = 1;\n");
  await fs.writeFile(path.join(cwd, "similar.ts"), "export const value = 1;\n");
  const outside = path.join(path.dirname(cwd), `${path.basename(cwd)}-outside.ts`);
  await fs.writeFile(outside, "leave me alone\n");
  await fs.symlink(outside, path.join(cwd, "linked.ts"));
  const tools = createTools(cwd, undefined, undefined, undefined, {
    access: "scopedWrite",
    allowedWritePaths: ["allowed.ts", "allowd.ts", "linked.ts"],
  });
  assert.equal(tools.bash, undefined);
  assert.equal(tools.delegate_tasks, undefined);

  const denied = await tools.write_file.execute({ filePath: "similar.ts", content: "changed\n" }, cwd);
  assert.match(typeof denied === "string" ? denied : denied.output, /may not modify/);
  const missingEdit = await tools.edit_file.execute({ filePath: "allowd.ts", oldString: "x", newString: "y" }, cwd);
  assert.match(typeof missingEdit === "string" ? missingEdit : missingEdit.output, /File not found/);
  const symlinkWrite = await tools.write_file.execute({ filePath: "linked.ts", content: "changed\n" }, cwd);
  assert.match(typeof symlinkWrite === "string" ? symlinkWrite : symlinkWrite.output, /symbolic link/);
  assert.equal(await fs.readFile(outside, "utf8"), "leave me alone\n");

  const allowed = await tools.write_file.execute({
    filePath: "allowed.ts",
    content: "export const value = 2;\n",
    expectedHash: createHash("sha256").update("export const value = 1;\n").digest("hex"),
  }, cwd);
  assert.match(typeof allowed === "string" ? allowed : allowed.output, /Successfully wrote/);
  assert.equal(await fs.readFile(path.join(cwd, "allowed.ts"), "utf8"), "export const value = 2;\n");
  await fs.rm(cwd, { recursive: true, force: true });
  await fs.rm(outside, { force: true });
});

test("read-only workers receive no mutation or delegation capabilities", async () => {
  const tools = createTools(process.cwd(), undefined, undefined, undefined, {
    access: "readOnly",
    delegateTool: { name: "delegate_tasks", description: "delegate", parameters: { type: "object", properties: {} }, execute: async () => "delegated" },
  });
  for (const name of ["write_file", "edit_file", "bash", "http_request", "security_state", "record_finding", "delegate_tasks"]) {
    assert.equal(tools[name], undefined, `${name} must not be exposed to read-only workers`);
  }
  assert.ok(tools.read_file);
  assert.ok(tools.grep_code);
});

test("subagent policy clamps fan-out and rejects implementation paths outside workspace", () => {
  const policy = resolveSubagentOptions({ maxParallel: 100, maxTasksPerRun: 50, maxTotalTokens: 900_000 });
  assert.equal(policy.maxParallel, 4);
  assert.equal(policy.maxTasksPerRun, 12);
  assert.equal(policy.maxTotalTokens, 300_000);

  assert.throws(() => createSubagentRunnerOptions({
    parent: {},
    cwd: "/workspace/project",
    task: { role: "implement", task: "edit it", files: ["../outside.ts"] },
    model: "model",
    maxTotalTokens: 100,
    maxSteps: 2,
  }), /inside the workspace/);
});

test("delegation reserves unused capacity until a worker settles and labels partial output", async () => {
  let settle!: (value: AgentRunResult) => void;
  const policy = resolveSubagentOptions({ maxTotalTokens: 100, maxTokensPerAgent: 100 });
  const delegate = createDelegateTasksTool(policy, "fixture", () => new Promise(resolve => { settle = resolve; }), () => 100);
  const args = { tasks: [{ role: "explore", task: "Read the release notes" }] };
  const first = delegate.execute(args, process.cwd());
  assert.match(String(await delegate.execute(args, process.cwd())), /budget is exhausted/);
  settle({
    text: "Found the release date.",
    messages: [], steps: 1, stopReason: "step_limit",
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, reported: false },
  });
  assert.match(String(await first), /Status: partial[\s\S]*stopped: step_limit/);
  assert.match(String(await delegate.execute(args, process.cwd())), /budget is exhausted/);
});
