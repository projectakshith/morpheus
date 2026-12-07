#!/usr/bin/env node

/**
 * Morpheus CLI Entry Point
 */

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite is an experimental feature/i.test(warning.message)) return;
  console.warn(warning);
});

const [command, ...rest] = process.argv.slice(2);

const shouldGuardTerminal =
  process.env.MORPHEUS_GUARDED !== "1" &&
  process.env.MORPHEUS_NO_GUARD !== "1" &&
  Boolean(process.stdout.isTTY && process.stdin.isTTY) &&
  command !== "autopilot" &&
  command !== "research" &&
  command !== "serve";

if (shouldGuardTerminal) {
  const selfPath = fileURLToPath(import.meta.url);
  const entry = selfPath.endsWith(".ts")
    ? path.resolve(path.dirname(selfPath), "morpheus.mjs")
    : selfPath;
  const child = spawn(process.execPath, [...process.execArgv, entry, ...process.argv.slice(2)], {
    stdio: "inherit",
    env: { ...process.env, MORPHEUS_GUARDED: "1" },
  });

  // Let the child handle Ctrl+C / raw mode; parent only forwards termination signals.
  const ignoreSigint = () => {};
  process.on("SIGINT", ignoreSigint);
  const forwardSignal = (sig: NodeJS.Signals) => {
    child.kill(sig);
  };
  process.on("SIGTERM", forwardSignal);
  process.on("SIGHUP", forwardSignal);

  child.on("exit", (code, signal) => {
    process.off("SIGINT", ignoreSigint);
    process.off("SIGTERM", forwardSignal);
    process.off("SIGHUP", forwardSignal);
    try {
      // Always disable SGR mouse tracking and restore background even if the child aborted (e.g. SIGABRT).
      process.stdout.write("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b]111\x07");
    } catch {}
    if (signal) {
      const sigNum = (os.constants.signals as Record<string, number>)[signal] ?? 1;
      process.exit(128 + sigNum);
    }
    process.exit(code ?? 0);
  });
} else {
  const main =
    command === "autopilot"
      ? import("../src/autopilot/cli").then((m) => m.runAutopilotCLI(rest))
      : command === "research"
      ? import("../src/research/cli").then(async (m) => { process.exitCode = await m.runResearchCLI(rest); })
      : command === "serve"
      ? import("../src/server/cli").then((m) => m.runServe(rest))
      : import("../src/cli/index").then((m) => m.runCLI());

  main.catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
