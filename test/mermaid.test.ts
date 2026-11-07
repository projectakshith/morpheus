import test from "node:test";
import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { terminalMermaid, parseFlowchart, previewMermaid } from "../src/cli/mermaid";
import { MarkdownFormatter } from "../src/cli/format";
import { cellWidth } from "../src/display/cells";
import { getGlyphMode, setGlyphMode } from "../src/cli/glyphs";
import { theme } from "../src/cli/theme";

test("Mermaid flowchart renders terminal boxes and connections without showing source", () => {
  const result = terminalMermaid('flowchart TD\n A[Request] --> B{Ready?}\n B -->|Yes| C[Run]', 100);
  assert.equal(result.diagram, true);
  const text = stripVTControlCharacters(result.lines.join("\n"));
  assert.match(text, /Request/);
  assert.match(text, /Ready\?/);
  assert.match(text, /Yes/);
  assert.match(text, /[┌┏╭+]/);
  assert.ok(!text.includes("flowchart TD"));
  for (const line of result.lines) assert.ok(cellWidth(line) <= 100);
});

test("streaming fences buffer then produce rows that must not be word wrapped", () => {
  const formatter = new MarkdownFormatter(100);
  assert.deepEqual(formatter.processLine("```mermaid"), []);
  assert.deepEqual(formatter.processLine("graph LR; A[Start] --> B[Done]"), []);
  assert.match(stripVTControlCharacters(formatter.flush()[0]), /Preparing diagram/);
  const rows = formatter.processLine("```");
  assert.ok(rows.length > 2);
  assert.ok(rows.every(row => formatter.isDiagramRow(row)));
  assert.deepEqual(formatter.processLine("Normal paragraph"), ["Normal paragraph"]);
});

test("wide diagrams reflow into bounded cards and invalid diagrams preserve source", () => {
  const source = "graph LR; A[First long node] --> B[Another long node]";
  const result = terminalMermaid(source, 12);
  assert.equal(result.diagram, true);
  assert.ok(result.lines.every(line => cellWidth(line) <= 16));
  assert.ok(!result.lines.includes(source));
  const invalid = terminalMermaid("not a valid diagram", 100);
  assert.equal(invalid.diagram, false);
  assert.ok(invalid.lines.includes("not a valid diagram"));
});

test("heading text uses green for main headings and blue for subheadings", () => {
  const formatter = new MarkdownFormatter();
  const green = theme.hexToRgb(theme.accentBright).join(";");
  const blue = theme.hexToRgb(theme.subheading).join(";");
  assert.ok(formatter.formatSingleLine("# Main")!.includes(`\x1b[38;2;${green}m\x1b[1mMain`));
  assert.ok(formatter.formatSingleLine("## Section")!.includes(`\x1b[38;2;${blue}m\x1b[1mSection`));
  assert.ok(formatter.formatSingleLine("### Detail")!.includes(`\x1b[38;2;${blue}m\x1b[1mDetail`));
});

test("Mermaid respects ASCII glyph mode", () => {
  const previous = getGlyphMode();
  try {
    setGlyphMode("ascii");
    const result = terminalMermaid("graph TD; A --> B", 100);
    assert.equal(result.diagram, true);
    assert.doesNotMatch(stripVTControlCharacters(result.lines.join("\n")), /[┌┐└┘│─]/);
  } finally { setGlyphMode(previous); }
});

test("native renderer preserves branches, loops, chained statements and quoted semicolons", () => {
  const source = 'flowchart TD; A["User; request"] --> B[Identify task]; B --> C{Need more information?}; C -- "Yes" --> D[Ask a question]; D --> B; C -- "No" --> E[Choose workflow]; E --> Z[Report result]';
  const graph = parseFlowchart(source);
  assert.equal(graph.nodes.length, 6);
  assert.equal(graph.edges.length, 6);
  assert.equal(graph.nodes[0].label, "User; request");
  assert.ok(graph.edges.some(edge => edge.source === "D" && edge.target === "B"));
  const rendered = terminalMermaid(source, 42);
  assert.equal(rendered.diagram, true);
  for (const line of rendered.lines) assert.ok(cellWidth(line) <= 42);
  const text = stripVTControlCharacters(rendered.lines.join("\n"));
  assert.match(text, /Yes[\s\S]*\[D\]/);
  assert.match(text, /No[\s\S]*\[E\]/);
  const preview = previewMermaid(source, 42);
  assert.ok(preview.lines.length <= 10);
  assert.match(stripVTControlCharacters(preview.lines.at(-1)!), /click to expand/);
});
