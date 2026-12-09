import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const testDir = path.resolve(process.cwd(), "test");
const testFiles = fs
  .readdirSync(testDir)
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => path.join("test", f));

const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
const result = spawnSync(cmd, ["tsx", "--test", ...testFiles], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(result.status ?? 0);
