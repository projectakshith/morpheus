#!/usr/bin/env node

/**
 * Morpheus CLI Entry Point
 */

process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning" && /SQLite is an experimental feature/i.test(warning.message)) return;
  console.warn(warning);
});

const [command, ...rest] = process.argv.slice(2);

const main =
  command === "autopilot"
    ? import("../src/autopilot/cli").then((m) => m.runAutopilotCLI(rest))
    : command === "serve"
    ? import("../src/server/cli").then((m) => m.runServe(rest))
    : import("../src/cli/index").then((m) => m.runCLI());

main.catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
