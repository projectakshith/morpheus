#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(__dirname, "morpheus.ts");
const cmd = process.platform === "win32" ? "npx.cmd" : "npx";
const res = spawnSync(cmd, ["tsx", entry, ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(res.status ?? 0);
