import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "ink";
import { StatusBar } from "../src/cli/components/StatusBar";
import { DiffColumn } from "../src/cli/components/DiffColumn";

test("status details omit repeated context and exit hints", () => {
  const output = renderToString(React.createElement(StatusBar, {
    status: "idle",
    stepCount: 0,
    maxSteps: 25,
    elapsedSeconds: 0,
    width: 100,
  }), { columns: 100 });
  const line = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n").find((value) => value.includes("idle")) ?? "";
  assert.ok(line.length > 0);
  assert.doesNotMatch(line, /ctx|ctrl\+c/);
  assert.match(line, /idle/);
  assert.match(line, /step 0\/25/);
});

test("split view status omits duplicate context and exit hints", () => {
  const output = renderToString(React.createElement(DiffColumn, {
    width: 80,
    height: 4,
    lines: [],
    statusInfo: { status: "idle", stepCount: 0, maxSteps: 25, elapsedSeconds: 0 },
  }), { columns: 80 });
  assert.doesNotMatch(output, /ctx|ctrl\+c/);
  assert.match(output, /idle · step 0\/25 · 0:00/);
});
