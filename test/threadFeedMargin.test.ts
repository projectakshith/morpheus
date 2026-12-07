import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { Box, renderToString } from "ink";
import { buildThreadFeedLines } from "../src/cli/components/ThreadFeed";
import type { Thread } from "../src/cli/types";

test("buildThreadFeedLines renders wide-terminal margin tool notes without NaN truncation width", () => {
  const threads: Thread[] = [
    {
      id: "t1",
      index: 0,
      prompt: "inspect the workspace and check status",
      response: "",
      isExpanded: true,
      status: "running",
      stepCount: 2,
      startTime: 1000,
      steps: [
        {
          id: "s1",
          type: "tool",
          name: "read_file",
          args: { path: "src/cli/components/ThreadFeed.tsx" },
          isRunning: false,
          outputSummary: "ok",
        },
        {
          id: "s2",
          type: "tool",
          name: "bash",
          args: { command: "git status" },
          isRunning: true,
        },
      ],
    },
  ];

  const lines = buildThreadFeedLines({
    threads,
    leftWidth: 120,
    feedHeight: 20,
    maxLineWidth: 88,
  });

  assert.ok(lines.length > 0);
  const rendered = renderToString(
    React.createElement(
      Box,
      { flexDirection: "column", width: 120 },
      lines.map((line) =>
        React.createElement(Box, { key: line.id, height: 1, overflow: "hidden" }, line.node)
      )
    ),
    { columns: 120 }
  );

  assert.match(rendered, /ThreadFeed\.tsx|git status/);
  assert.ok(lines.some((l) => l.toolModalId === "s1"));
});

test("buildThreadFeedLines does not render live thinking scanner for completed/resumed threads with stale isRunning steps", () => {
  const threads: Thread[] = [
    {
      id: "t-old",
      index: 0,
      prompt: "old resumed prompt",
      response: "done",
      isExpanded: true,
      status: "completed",
      stepCount: 1,
      startTime: Date.now() - 600_000,
      durationMs: 5000,
      steps: [
        {
          id: "s-think",
          type: "thinking",
          content: "stale thought",
          isRunning: true,
          startTime: Date.now() - 600_000,
          durationMs: 2000,
        },
      ],
    },
  ];

  const lines = buildThreadFeedLines({
    threads,
    leftWidth: 100,
    feedHeight: 20,
    maxLineWidth: 88,
  });

  const rendered = renderToString(
    React.createElement(
      Box,
      { flexDirection: "column", width: 100 },
      lines.map((line) =>
        React.createElement(Box, { key: line.id, height: 1, overflow: "hidden" }, line.node)
      )
    ),
    { columns: 100 }
  );

  assert.doesNotMatch(rendered, /thinking \(/);
  assert.match(rendered, /thought \(2\.0s\)/);
});

test("buildThreadFeedLines renders turn-level diff summary for completed turns with edits", () => {
  const threads: Thread[] = [
    {
      id: "t-edit",
      index: 0,
      prompt: "update footer",
      response: "Updated.",
      isExpanded: true,
      status: "completed",
      stepCount: 1,
      startTime: 1000,
      durationMs: 1200,
      steps: [
        {
          id: "s-edit",
          type: "tool",
          name: "edit_file",
          args: {
            filePath: "src/cli/components/UsageFooter.tsx",
          },
          isRunning: false,
          output: "@@ -1,1 +1,3 @@\n-a\n+b\n+c\n+d\n",
          outputSummary: "edited",
        },
      ],
    },
  ];

  const lines = buildThreadFeedLines({
    threads,
    leftWidth: 100,
    feedHeight: 20,
    maxLineWidth: 88,
  });

  const rendered = renderToString(
    React.createElement(
      Box,
      { flexDirection: "column", width: 100 },
      lines.map((line) =>
        React.createElement(Box, { key: line.id, height: 1, overflow: "hidden" }, line.node)
      )
    ),
    { columns: 100 }
  );

  assert.match(rendered, /1 tool · 1 edit/);
  assert.match(rendered, /\+3 −1/);
});

test("buildThreadFeedLines renders notes and tools sequentially with live thinking at the bottom", () => {
  const threads: Thread[] = [
    {
      id: "t-seq",
      index: 0,
      prompt: "check files",
      response: "",
      isExpanded: true,
      status: "running",
      stepCount: 4,
      startTime: Date.now() - 5000,
      steps: [
        { id: "th0", type: "thinking", content: "first thought", isRunning: false, durationMs: 1000 },
        { id: "n1", type: "note", content: "First note." },
        {
          id: "t1",
          type: "tool",
          name: "read_file",
          args: { filePath: "src/a.ts" },
          isRunning: false,
          outputSummary: "10 lines",
        },
        { id: "th2", type: "thinking", content: "second thought", isRunning: false, durationMs: 1500 },
        { id: "n2", type: "note", content: "Second note." },
        {
          id: "th1",
          type: "thinking",
          content: "planning next step",
          isRunning: true,
          startTime: Date.now() - 1000,
        },
      ],
    },
  ];

  const lines = buildThreadFeedLines({
    threads,
    leftWidth: 100,
    feedHeight: 20,
    maxLineWidth: 88,
  });

  const rendered = renderToString(
    React.createElement(
      Box,
      { flexDirection: "column", width: 100 },
      lines.map((line) =>
        React.createElement(Box, { key: line.id, height: 1, overflow: "hidden" }, line.node)
      )
    ),
    { columns: 100 }
  );

  const i0 = rendered.indexOf("first thought");
  const i1 = rendered.indexOf("First note.");
  const i2 = rendered.indexOf("a.ts");
  const i2b = rendered.indexOf("second thought");
  const i3 = rendered.indexOf("Second note.");
  const i4 = rendered.indexOf("thinking (");
  assert.ok(i0 >= 0 && i1 > i0 && i2 > i1 && i2b > i2 && i3 > i2b && i4 > i3, `expected sequential order, got ${rendered}`);
});
