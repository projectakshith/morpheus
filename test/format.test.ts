import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { glyphs, getGlyphMode, setGlyphMode } from "../src/cli/glyphs";
import { MarkdownFormatter } from "../src/cli/format";
import { wrapLine, visibleLength, stripAnsi } from "../src/cli/utils/text";

describe("MarkdownFormatter", () => {
  it("strips raw backticks and applies cyan styling to inline code", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatInline("Use `npm run dev` to start.");
    assert.ok(!result.includes("`npm run dev`"), "Raw backticks should not remain");
    assert.ok(result.includes("npm run dev"), "Code text should remain");
  });

  it("formats bold text and strips raw asterisks", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatInline("This is **important** information.");
    assert.ok(!result.includes("**"), "Raw double asterisks should not remain");
    assert.ok(result.includes("important"), "Bold text should remain");
  });

  it("handles combined bold and inline code like **1. `morpheus`**", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatSingleLine("**1. `morpheus`** (current working directory)");
    assert.ok(result !== null);
    assert.ok(!result.includes("**"), "Raw double asterisks should not remain");
    assert.ok(!result.includes("`"), "Raw backticks should not remain");
    assert.ok(stripAnsi(result).includes("1. "), "Number should remain");
    assert.ok(result.includes("morpheus"), "Project name should remain");
  });

  it("formats unordered bullet points", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatSingleLine("- First item");
    assert.ok(result !== null);
    assert.ok(stripAnsi(result).includes(`${glyphs.bullet} First item`), "Configured Morpheus glyph should replace dash");
  });

  it("formats standard numbered lists", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatSingleLine("1. Step one");
    assert.ok(result !== null);
    assert.ok(result.includes("1."), "Number prefix should remain");
    assert.ok(result.includes("Step one"), "Item content should remain");
  });

  it("formats fenced code blocks", () => {
    const formatter = new MarkdownFormatter();
    const header = formatter.formatSingleLine("```typescript");
    assert.ok(header !== null && header.includes("typescript"), "Language should be in block header");
    assert.ok(header.includes("┌"), "Top corner should be present");

    const code = formatter.formatSingleLine("const answer = 42;");
    assert.ok(code !== null && code.includes("│"), "Code line should have gutter");
    assert.ok(stripAnsi(code).includes("const answer = 42;"), "Code line content should be preserved");
    assert.ok(code.includes("\x1b["), "Code should have syntax highlighting ANSI codes");

    const footer = formatter.formatSingleLine("```");
    assert.ok(footer !== null && footer.includes("└"), "Bottom corner should be present");
  });

  it("formats headers cleanly", () => {
    const formatter = new MarkdownFormatter();
    const h1 = formatter.formatSingleLine("# Title");
    assert.ok(h1 !== null && h1.includes("Title"));
    assert.ok(!h1.startsWith("#"));

    const h2 = formatter.formatSingleLine("## Section");
    assert.ok(h2 !== null && h2.includes("Section"));
    assert.ok(!h2.startsWith("##"));
  });

  it("renders markdown tables with proper Unicode borders and aligned columns", () => {
    const formatter = new MarkdownFormatter();
    const tableLines = [
      "| Entry | Type | Last modified |",
      "|---|---|---|",
      "| morpheus/ | directory (current project) | Sep 27 13:50 |",
      "| ratio-d/ | directory | Sep 26 13:15 |",
    ];

    const rendered = formatter.renderTable(tableLines);
    assert.ok(rendered.length >= 4, "Should produce top border, header, separator, data rows, bottom border");
    assert.ok(rendered[0].includes("┌"), "Top border should have ┌");
    assert.ok(rendered[0].includes("┬"), "Top border should have ┬");
    assert.ok(rendered[0].includes("┐"), "Top border should have ┐");
    assert.ok(rendered.some(l => l.includes("├") && l.includes("┼") && l.includes("┤")), "Should have middle separator");
    assert.ok(rendered[rendered.length - 1].includes("└") && rendered[rendered.length - 1].includes("┘"), "Bottom border should have └ and ┘");
    assert.ok(rendered.some(l => l.includes("morpheus/")), "Content should be present");
  });

  it("buffers streaming table lines and flushes complete table", () => {
    const formatter = new MarkdownFormatter();
    const step1 = formatter.processLine("| A | B |");
    assert.deepEqual(step1, [], "Table lines should be buffered while streaming");

    const step2 = formatter.processLine("|---|---|");
    assert.deepEqual(step2, [], "Separator should be buffered");

    const step3 = formatter.processLine("| 1 | 2 |");
    assert.deepEqual(step3, [], "Data row should be buffered");

    const step4 = formatter.processLine("Done with table.");
    assert.ok(step4.length > 1, "Should output rendered table followed by normal line");
    assert.ok(step4.some(l => l.includes("┌")), "Should include rendered table");
    assert.ok(step4[step4.length - 1].includes("Done with table."), "Should include trailing line");
  });

  it("formats priority badges (P0, P1, P2, CRITICAL)", () => {
    const formatter = new MarkdownFormatter();
    const p0 = formatter.formatSingleLine("- P0: Critical buffer overflow");
    assert.ok(p0 !== null && p0.includes("[ P0 ]") && p0.includes("Critical buffer overflow"));

    const crit = formatter.formatSingleLine("CRITICAL: Root auth bypassed");
    assert.ok(crit !== null && crit.includes("[ CRITICAL ]") && crit.includes("Root auth bypassed"));

    const p1 = formatter.formatSingleLine("- P1: Inefficient compaction query");
    assert.ok(p1 !== null && p1.includes("[ P1 ]") && p1.includes("Inefficient compaction query"));

    const p2 = formatter.formatSingleLine("- P2: Missing docstring in helper");
    assert.ok(p2 !== null && p2.includes("[ P2 ]") && p2.includes("Missing docstring in helper"));
  });
});

describe("ANSI-aware wrapLine", () => {
  it("does not prematurely wrap lines containing ANSI escape sequences", () => {
    const ansiText = "\x1b[36mwordOne\x1b[39m \x1b[32mwordTwo\x1b[39m \x1b[1mwordThree\x1b[22m";
    // Visible length is 7 + 1 + 7 + 1 + 9 = 25
    assert.equal(visibleLength(ansiText), 25);
    const wrapped = wrapLine(ansiText, 30);
    assert.equal(wrapped.length, 1, "Should fit on a single line when visible length <= 30");
  });

  it("wraps text exceeding maxWidth with hanging indent for bullet lists", () => {
    const bulletText = "  • First item that has enough words to certainly exceed thirty characters width";
    const wrapped = wrapLine(bulletText, 35);
    assert.ok(wrapped.length >= 2, "Should wrap across multiple lines");
    assert.ok(wrapped[0].startsWith("  • "), "First line has bullet prefix");
    assert.ok(wrapped[1].startsWith("    "), "Second line has 4-space hanging indent");
  });

  it("wraps numbered lists with hanging indent", () => {
    const numText = "  1. First instruction that is exceptionally long and will exceed the specified width";
    const wrapped = wrapLine(numText, 35);
    assert.ok(wrapped.length >= 2, "Should wrap across multiple lines");
    assert.ok(wrapped[0].startsWith("  1. "), "First line has number prefix");
    assert.ok(wrapped[1].startsWith("     "), "Second line aligns with content");
  });
});


describe("Morpheus list styling", () => {
  it("keeps nested bullets and wrapped continuations aligned with a subtle rail", () => {
    const previous = getGlyphMode();
    try {
      setGlyphMode("unicode");
      const formatter = new MarkdownFormatter();
      const line = formatter.formatSingleLine("  - **verification:** run the narrowest useful test then report the result clearly")!;
      const wrapped = wrapLine(line, 35).map(stripAnsi);
      assert.ok(wrapped[0].startsWith(`    ${glyphs.bullet} verification:`));
      assert.ok(wrapped.length > 1);
      for (const continuation of wrapped.slice(1)) {
        assert.ok(continuation.startsWith("    │ "));
        assert.ok(visibleLength(continuation) <= 35);
      }
      assert.equal(stripAnsi(formatter.formatSingleLine("more detail")!), "    │ more detail");
    } finally { setGlyphMode(previous); }
  });

  it("respects ASCII mode and leaves code blocks and numbered lists intact", () => {
    const previous = getGlyphMode();
    try {
      setGlyphMode("ascii");
      const formatter = new MarkdownFormatter();
      const bullet = stripAnsi(formatter.formatSingleLine("- example")!);
      assert.ok(bullet.includes(`${glyphs.bullet} example`));
      assert.ok(!/[◈│]/.test(bullet));
      assert.match(stripAnsi(formatter.formatSingleLine("2. next step")!), /2\. next step/);
      formatter.formatSingleLine("```text");
      assert.ok(stripAnsi(formatter.formatSingleLine("- literal code")!).endsWith("- literal code"));
    } finally { setGlyphMode(previous); }
  });
});

describe("Readable response sections", () => {
  it("separates labeled points into title and body rows with space between items", () => {
    const formatter = new MarkdownFormatter();
    const first = formatter.processLine("- **Less ceremony:** Skip extra checks for tiny edits.").map(stripAnsi);
    const second = formatter.processLine("- **Better verification:** Run a useful test.").map(stripAnsi);
    assert.deepEqual(first, [`  ${glyphs.bullet} Less ceremony:`, "    Skip extra checks for tiny edits."]);
    assert.deepEqual(second, ["", `  ${glyphs.bullet} Better verification:`, "    Run a useful test."]);
    const wrapped = wrapLine(formatter.processLine("Keep the description aligned across additional source lines as well.")[0], 35).map(stripAnsi);
    for (const line of wrapped) assert.ok(line.startsWith("    "));
  });

  it("spaces ordinary and numbered points without modifying code", () => {
    const formatter = new MarkdownFormatter();
    formatter.processLine("1. First step");
    assert.equal(formatter.processLine("2. Next step")[0], "");
    formatter.processLine("");
    assert.notEqual(formatter.processLine("- After a blank")[0], "");
    formatter.processLine("```text");
    assert.equal(formatter.processLine("- **literal** content").length, 1);
  });

  it("restores the theme text color after markers instead of leaking terminal colors", () => {
    const formatter = new MarkdownFormatter();
    const result = formatter.formatSingleLine("- Some explanation")!;
    assert.ok(!result.includes("\x1b[0m"));
    assert.match(result, /\x1b\[38;2;\d+;\d+;\d+m Some explanation/);
  });
});
