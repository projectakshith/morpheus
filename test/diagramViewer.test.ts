import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { diagramViewport, extractDiagrams } from "../src/cli/components/DiagramModal";
import { terminalMermaid } from "../src/cli/mermaid";
import { cellWidth } from "../src/display/cells";

test("viewer discovers completed diagrams across responses, ignoring incomplete fences", () => {
  assert.deepEqual(extractDiagrams([
    "Before\n```mermaid\ngraph TD\nA --> B\n```\nAfter\n```mermaid\ngraph LR\nC --> D\n```",
    "```mermaid\ngraph TD\nE --> F",
  ]), ["graph TD\nA --> B", "graph LR\nC --> D"]);
});

test("expanded viewer keeps labels and branches within its available width", () => {
  const result = terminalMermaid("graph LR; A[Start] --> B[Middle] --> C[Rightmost destination]", 32);
  assert.equal(result.diagram, true);
  const full = stripVTControlCharacters(result.lines.join("\n"));
  assert.match(full, /Rightmost destination/);
  assert.ok(result.lines.every(line => cellWidth(line) <= 32));
  assert.deepEqual(diagramViewport(["top", "middle", "bottom"], 0, 1, 20, 1), ["middle"]);
});

import React from "react";
import { render } from "ink";
import { Writable } from "node:stream";
import { useMouseEvents, type MouseEventsOptions } from "../src/cli/hooks/useMouseEvents";
import { buildThreadFeedLines } from "../src/cli/components/ThreadFeed";
import { diagramWheelAction } from "../src/cli/components/DiagramModal";

test("diagram preview rows carry their original source for click-to-open", () => {
  const source = "graph TD; A[Start] --> B[Done]";
  const lines = buildThreadFeedLines({
    threads: [{ id: "diagram", index: 1, prompt: "draw flow", response: `\u0060\u0060\u0060mermaid\n${source}\n\u0060\u0060\u0060`, steps: [], status: "completed", stepCount: 0, startTime: 0 }],
    leftWidth: 80, feedHeight: 30, maxLineWidth: 74,
  });
  assert.ok(lines.filter(line => line.diagramSource === source).length >= 3);
  const header = lines.findIndex(line => line.id === "diagram_asst_hdr");
  assert.ok(lines[header + 1].id.startsWith("diagram_asst_line_"));
});

test("mouse handler opens the diagram at the clicked preview row", async () => {
  const stdout = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const ref = <T,>(current: T) => ({ current });
  const opened: string[] = [];
  const noop = () => {};
  const options: MouseEventsOptions = {
    activeModal: "none", isIntroActive: false, setIsIntroActive: noop, isSplitLayout: false, leftWidth: 80,
    visibleLinesRef: ref([{ id: "preview", threadId: "t", diagramSource: "graph TD; A --> B", node: null }]),
    visibleRightLinesRef: ref([]), maxScrollRef: ref(0), maxRightScrollRef: ref(0), isUserScrolledRef: ref(false), isRightUserScrolledRef: ref(false), currentRightScrollRef: ref(0),
    setScrollOffset: noop, setRightScrollTop: noop, setCollapsedThreadIds: noop, setExpandedFileEdits: noop, setExpandedToolIds: noop,
    onOpenDiagram: source => opened.push(source),
  };
  function Hook({ options }: { options: MouseEventsOptions }) { useMouseEvents(options); return null; }
  const app = render(React.createElement(Hook, { options }), { stdout, stderr: stdout, interactive: false, patchConsole: false });
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    process.stdin.emit("data", "\x1b[<0;5;3M");
    assert.deepEqual(opened, ["graph TD; A --> B"]);
  } finally { app.unmount(); process.stdin.pause(); stdout.destroy(); }
});

test("diagram wheel button codes map to bounded viewport movement", () => {
  assert.deepEqual(diagramWheelAction(64), { axis: "y", delta: -3 });
  assert.deepEqual(diagramWheelAction(65), { axis: "y", delta: 3 });
  assert.deepEqual(diagramWheelAction(66), { axis: "x", delta: -3 });
  assert.deepEqual(diagramWheelAction(67), { axis: "x", delta: 3 });
  assert.equal(diagramWheelAction(0), null);
});
