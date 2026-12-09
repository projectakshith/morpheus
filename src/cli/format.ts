import picocolors from "picocolors";
const pc = picocolors.createColors(true);
import { highlightCode } from "./highlight";
import { cellWidth, truncateCells } from "../display/cells";
import { glyphs, getGlyphMode } from "./glyphs";
import { theme } from "./theme";
import { previewMermaid } from "./mermaid";
import { wrapLine } from "./utils/text";

// Restore the response foreground after an accent instead of resetting to the
// terminal's default color in the middle of a paragraph.
function tint(color: string, text: string): string {
  const [r, g, b] = theme.hexToRgb(color);
  const [tr, tg, tb] = theme.hexToRgb(theme.text);
  return `\x1b[38;2;${r};${g};${b}m${text}\x1b[38;2;${tr};${tg};${tb}m`;
}

function headingIcon(title: string, level: 1 | 2 | 3): string {
  const value = title.replace(/[`*_]/g, "").trim().toLowerCase();
  if (/\b(summary|overview|answer|result|conclusion)\b/.test(value)) return glyphs.outline;
  if (/\b(plan|steps|approach|next|action|todo)\b/.test(value)) return glyphs.arrowRight;
  if (/\b(complete|success|passed|verified|done)\b/.test(value)) return glyphs.success;
  if (/\b(error|failed|failure|issue|bug)\b/.test(value)) return glyphs.error;
  if (/\b(warn|warning|risk|blocked|caution)\b/.test(value)) return glyphs.warning;
  if (/\b(note|tip|important|detail|context)\b/.test(value)) return glyphs.info;
  if (/\b(file|files|change|diff|code)\b/.test(value)) return glyphs.fileEdit;
  if (/\b(test|tests|verification|checks)\b/.test(value)) return glyphs.success;
  if (/\b(usage|token|quota|limit)\b/.test(value)) return glyphs.chip;
  if (/\b(progress|timeline|time)\b/.test(value)) return glyphs.clock;
  if (/\b(question|questions|clarification)\b/.test(value)) return glyphs.info;
  if (/\b(search|research|sources)\b/.test(value)) return glyphs.search;
  return level === 1 ? glyphs.spark : level === 2 ? glyphs.bullet : glyphs.bulletOpen;
}

/**
 * Terminal markdown formatter with streaming table buffering and ANSI styling.
 */
export class MarkdownFormatter {
  private inCodeBlock = false;
  private codeBlockLang = "";
  private tableBuffer: string[] = [];
  private activeListIndent: string | null = null;
  private inSubSection = false;
  private previousListItem = false;
  private mermaidBuffer: string[] | null = null;
  private diagramRows = new Set<string>();
  private tableRows = new Set<string>();
  private diagramSources = new Map<string, string>();
  diagramSource(line: string): string | undefined { return this.diagramSources.get(line); }

  constructor(private readonly width = 80) {}

  isDiagramRow(line: string): boolean { return this.diagramRows.has(line); }
  isTableRow(line: string): boolean { return this.tableRows.has(line); }

  reset() {
    this.inCodeBlock = false;
    this.codeBlockLang = "";
    this.tableBuffer = [];
    this.activeListIndent = null;
    this.inSubSection = false;
    this.previousListItem = false;
    this.mermaidBuffer = null;
    this.diagramRows.clear();
    this.tableRows.clear();
    this.diagramSources.clear();
  }

  /**
   * Processes an incoming line of text.
   * Returns an array of formatted lines ready to print (may be empty if buffering a table).
   */
  processLine(raw: string): string[] {
    const trimmed = raw.trim();
    if (this.mermaidBuffer !== null) {
      if (/^```\s*$/.test(trimmed)) {
        const source = this.mermaidBuffer.join("\n");
        const rendered = previewMermaid(source, this.width);
        this.mermaidBuffer = null;
        if (rendered.diagram) for (const line of rendered.lines) { this.diagramRows.add(line); this.diagramSources.set(line, source); }
        return rendered.lines;
      }
      this.mermaidBuffer.push(raw);
      return [];
    }
    if (!this.inCodeBlock && /^```mermaid\s*$/i.test(trimmed)) {
      this.mermaidBuffer = [];
      this.activeListIndent = null;
      this.previousListItem = false;
      return [];
    }

    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      this.tableBuffer.push(trimmed);
      return [];
    }

    const output: string[] = [];

    if (this.tableBuffer.length > 0) {
      output.push(...this.renderTable(this.tableBuffer));
      this.tableBuffer = [];
    }

    const listItem = !this.inCodeBlock && /^(\s*)(?:[-*+]\s+|\d+\.\s+|\*\*\d+\.\s+)/.test(raw);
    if (listItem && this.previousListItem) output.push("");

    // A bold lead-in is a small section title, with its explanation on the next
    // aligned row. This also works when the response is being streamed.
    const titledItem = listItem ? raw.match(/^(\s*)[-*+]\s+\*\*([^*]+)\*\*\s*:?\s*(\S.*)$/) : null;
    if (titledItem) {
      const [, indent, title, body] = titledItem;
      if (indent.length > 0 && getGlyphMode() !== "ascii") {
        output.push(`${indent}  ${tint(theme.border, "├─")} ${tint(theme.accentBright, glyphs.bullet)} ${tint(theme.text, pc.bold(title))}`);
        this.activeListIndent = `${indent}  ${tint(theme.border, "│")}    `;
        output.push(`${this.activeListIndent}${this.formatInline(body.trim())}`);
      } else {
        output.push(`${indent}  ${tint(theme.accentBright, glyphs.bullet)} ${tint(theme.subheading, pc.bold(title))}`);
        this.activeListIndent = `${indent}    `;
        output.push(`${this.activeListIndent}${this.formatInline(body.trim())}`);
      }
      this.previousListItem = true;
      return output;
    }

    const formatted = this.formatSingleLine(raw);
    if (formatted !== null) {
      output.push(formatted);
    }
    this.previousListItem = Boolean(trimmed && (listItem || this.activeListIndent));

    return output;
  }

  /**
   * Flushes any remaining buffered content (e.g. pending table at end of response).
   */
  flush(): string[] {
    if (this.mermaidBuffer !== null) return [tint(theme.muted, "Preparing diagram…")];
    if (this.tableBuffer.length > 0) {
      const output = this.renderTable(this.tableBuffer);
      this.tableBuffer = [];
      return output;
    }
    return [];
  }

  /**
   * Renders a buffered markdown table as an aligned Unicode box table.
   */
  renderTable(tableLines: string[]): string[] {
    const rows: string[][] = [];
    let separatorIndex = -1;

    for (const line of tableLines) {
      const trimmed = line.trim();
      if (/^\|[\s\-:|]+\|$/.test(trimmed)) {
        separatorIndex = rows.length - 1;
        continue;
      }
      const cells = this.splitTableRow(trimmed);
      if (cells.length > 0) {
        rows.push(cells);
      }
    }

    if (rows.length === 0) return [];

    const numCols = Math.max(...rows.map((r) => r.length));
    // Keep the whole table inside the pane. Markdown tables often contain long
    // descriptions; sizing columns to their longest source cell made them
    // overflow and caused Ink to clip different columns at different places.
    const maxCellWidth = Math.max(numCols * 3, this.width - (3 * numCols + 3));
    const desired = new Array(numCols).fill(3);
    for (const r of rows) {
      for (let i = 0; i < numCols; i++) {
        const cell = r[i] || "";
        const longestLine = Math.max(...cell.split("\n").map((part) => this.visibleLength(part)));
        desired[i] = Math.max(desired[i], longestLine);
      }
    }
    // Reserve enough room for each header first. Otherwise the proportional
    // allocator can make a header such as "Preferred capability" wrap onto a
    // misleading extra row even though the table has room for it.
    const header = rows[0];
    const headerWidths = Array.from({ length: numCols }, (_, i) =>
      Math.min(desired[i], this.visibleLength(header[i] || ""))
    );
    const requiredHeaderWidths = headerWidths.map((width) => Math.max(3, width));
    const colWidths = requiredHeaderWidths.reduce((sum, width) => sum + width, 0) <= maxCellWidth
      ? [...requiredHeaderWidths]
      : new Array(numCols).fill(3);
    let remaining = maxCellWidth - colWidths.reduce((sum, width) => sum + width, 0);
    while (remaining > 0) {
      let best = -1;
      let fillRatio = Number.POSITIVE_INFINITY;
      for (let i = 0; i < numCols; i++) {
        const target = colWidths[i] < requiredHeaderWidths[i] ? requiredHeaderWidths[i] : desired[i];
        if (colWidths[i] >= target) continue;
        const ratio = colWidths[i] / target;
        if (ratio < fillRatio) { best = i; fillRatio = ratio; }
      }
      if (best < 0) break;
      colWidths[best]++;
      remaining--;
    }

    const output: string[] = [];

    output.push(pc.dim("  ┌" + colWidths.map((w) => "─".repeat(w + 2)).join("┬") + "┐"));

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const isHeader = separatorIndex >= 0 ? r <= separatorIndex : r === 0;

      const cellLines: string[][] = [];
      for (let i = 0; i < numCols; i++) {
        const cell = row[i] || "";
        cellLines.push(wrapLine(this.formatInline(cell), colWidths[i], "").map((formatted) => {
          return this.padCell(isHeader ? pc.bold(formatted) : formatted, colWidths[i]);
        }));
      }

      const lineCount = Math.max(1, ...cellLines.map((lines) => lines.length));
      for (let line = 0; line < lineCount; line++) {
        const cells = cellLines.map((lines, index) => lines[line] ?? " ".repeat(colWidths[index]));
        output.push(pc.dim("  │ ") + cells.join(pc.dim(" │ ")) + pc.dim(" │"));
      }

      if (r === separatorIndex && r < rows.length - 1) {
        output.push(pc.dim("  ├" + colWidths.map((w) => "─".repeat(w + 2)).join("┼") + "┤"));
      }
    }

    output.push(pc.dim("  └" + colWidths.map((w) => "─".repeat(w + 2)).join("┴") + "┘"));

    for (const line of output) this.tableRows.add(line);

    return output;
  }

  private splitTableRow(line: string): string[] {
    const cells: string[] = [];
    let cell = "";
    let inCode = false;
    for (let i = 1; i < line.length - 1; i++) {
      const char = line[i];
      if (char === "`" && line[i - 1] !== "\\") inCode = !inCode;
      if (char === "|" && !inCode && line[i - 1] !== "\\") {
        cells.push(cell.trim().replace(/\\\|/g, "|"));
        cell = "";
      } else {
        cell += char;
      }
    }
    cells.push(cell.trim().replace(/\\\|/g, "|"));
    return cells;
  }

  /**
   * Formats a single non-table line.
   */
  formatSingleLine(raw: string): string | null {
    const trimmed = raw.trim();

    if (trimmed.startsWith("```")) {
      this.activeListIndent = null;
      if (this.inCodeBlock) {
        this.inCodeBlock = false;
        this.codeBlockLang = "";
        return pc.dim("  └──────────────────────────────────────");
      } else {
        this.inCodeBlock = true;
        this.codeBlockLang = trimmed.slice(3).trim();
        const header = this.codeBlockLang ? `── ${this.codeBlockLang} ` : "───";
        const fill = "─".repeat(Math.max(5, 38 - header.length));
        return pc.dim(`  ┌${header}${fill}`);
      }
    }

    if (this.inCodeBlock) {
      const highlighted = highlightCode(raw, this.codeBlockLang);
      return `  ${pc.dim("│")} ${highlighted}`;
    }

    if (!trimmed) {
      this.activeListIndent = null;
      if (this.inSubSection && getGlyphMode() !== "ascii") {
        return `  ${tint(theme.border, "│")}`;
      }
      return "";
    }

    if (/^(?:---|===|\*\*\*|___)\s*$/.test(trimmed)) {
      this.activeListIndent = null;
      return tint(theme.border, "  " + (getGlyphMode() === "ascii" ? "-" : "─").repeat(40));
    }

    // Add a small semantic cue to common standalone status lines without
    // decorating ordinary prose or code examples.
    const statusLine = raw.match(/^(\s*)(Done|Completed|Success|Passed|Error|Failed|Warning|Caution|Blocked|Note|Tip|Important|Next|Action|TODO|Result|Answer|Summary)\s*:\s*(.+)$/i);
    if (statusLine) {
      const [, indent, label, body] = statusLine;
      const kind = label.toLowerCase();
      const icon = /^(done|completed|success|passed)$/.test(kind) ? glyphs.success
        : /^(error|failed)$/.test(kind) ? glyphs.error
        : /^(warning|caution|blocked)$/.test(kind) ? glyphs.warning
        : /^(note|tip|important)$/.test(kind) ? glyphs.info
        : /^(next|action|todo)$/.test(kind) ? glyphs.arrowRight
        : glyphs.outline;
      const color = /^(done|completed|success|passed)$/.test(kind) ? theme.success
        : /^(error|failed)$/.test(kind) ? theme.error
        : /^(warning|caution|blocked)$/.test(kind) ? theme.warning
        : theme.accentBright;
      return `${indent}${tint(color, icon)} ${tint(color, pc.bold(label + ":"))} ${this.formatInline(body)}`;
    }

    const h1 = raw.match(/^#\s+(.+)$/);
    if (h1) {
      this.activeListIndent = null;
      this.inSubSection = false;
      const bar = getGlyphMode() === "ascii" ? "#" : "▌";
      return `${tint(theme.accentBright, bar)} ${tint(theme.accentBright, pc.bold(pc.underline(this.formatInline(h1[1]))))}`;
    }

    const h2 = raw.match(/^##\s+(.+)$/);
    if (h2) {
      this.activeListIndent = null;
      this.inSubSection = false;
      const bar = getGlyphMode() === "ascii" ? "##" : "▍";
      return `${tint(theme.accentBright, bar)} ${tint(theme.accentBright, pc.bold(this.formatInline(h2[1])))}`;
    }

    const h3 = raw.match(/^###+\s+(.+)$/);
    if (h3) {
      if (getGlyphMode() === "ascii") {
        this.activeListIndent = null;
        return `### ${pc.bold(this.formatInline(h3[1]))}`;
      }
      this.inSubSection = true;
      this.activeListIndent = `  ${tint(theme.border, "│")}    `;
      return `  ${tint(theme.border, "├─")} ${tint(theme.accentBright, "▸")} ${tint(theme.text, pc.bold(this.formatInline(h3[1])))}`;
    }

    const bq = raw.match(/^>\s*(.+)$/);
    if (bq) {
      this.activeListIndent = null;
      const callout = bq[1].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION|DANGER)\]\s*(.*)$/i);
      if (callout) {
        const kind = callout[1].toLowerCase();
        const isDanger = kind === "danger";
        const isWarning = isDanger || kind === "warning" || kind === "caution";
        const icon = isDanger ? glyphs.error : isWarning ? glyphs.warning : kind === "tip" ? glyphs.spark : glyphs.info;
        const color = isDanger ? theme.error : isWarning ? theme.warning : theme.accentBright;
        return `  ${tint(color, icon)} ${tint(color, pc.bold(kind.toUpperCase()))} ${this.formatInline(callout[2])}`;
      }
      return `  ${tint(theme.subheading, glyphs.info)} ${pc.dim("│")} ${pc.italic(this.formatInline(bq[1]))}`;
    }

    // Priority and callout badges (P0, P1, P2, CRITICAL, WARN, NOTE, FIX)
    const badge = raw.match(/^(\s*)(?:[-*+]\s+)?(?:\*\*|\[)?(P[0-3]|CRITICAL|SECURITY|WARN|WARNING|NOTE|FIX)(?:\*\*|\])?\s*[-:]\s*(.+)$/i);
    if (badge) {
      const indent = badge[1];
      const tag = badge[2].toUpperCase();
      const content = badge[3];
      let badgeStyled = "";
      if (tag === "P0" || tag === "CRITICAL" || tag === "SECURITY") {
        badgeStyled = `${tint(theme.error, glyphs.error)} ${pc.bold(pc.red(`[ ${tag} ]`))}`;
      } else if (tag === "P1" || tag === "WARN" || tag === "WARNING") {
        badgeStyled = `${tint(theme.warning, glyphs.warning)} ${pc.bold(pc.yellow(`[ ${tag} ]`))}`;
      } else if (tag === "P2" || tag === "NOTE" || tag === "FIX") {
        badgeStyled = `${tint(theme.diffHunk, glyphs.info)} ${pc.bold(pc.cyan(`[ ${tag} ]`))}`;
      } else {
        badgeStyled = pc.bold(pc.magenta(`[ ${tag} ]`));
      }
      this.activeListIndent = (indent || "") + "    ";
      return `${indent}  ${badgeStyled} ${this.formatInline(content)}`;
    }

    const boldNum = raw.match(/^(\s*)\*\*(\d+)\.\s*(.+?)\*\*(.*)$/);
    if (boldNum) {
      const indent = boldNum[1];
      const num = boldNum[2];
      const title = boldNum[3];
      const rest = boldNum[4];
      this.inSubSection = false;
      this.activeListIndent = (indent || "") + " ".repeat(num.length + 4);
      return `${indent}  ${tint(theme.accentBright, pc.bold(num + "."))} ${tint(theme.accentBright, pc.bold(this.formatInline(title)))}${this.formatInline(rest)}`;
    }

    const num = raw.match(/^(\s*)(\d+)\.\s+(.+)$/);
    if (num) {
      this.activeListIndent = (num[1] || "") + " ".repeat(num[2].length + 4);
      return `${num[1]}  ${tint(theme.accentBright, pc.bold(num[2] + "."))} ${this.formatInline(num[3])}`;
    }

    const checkbox = raw.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (checkbox) {
      const indent = checkbox[1] || "";
      const isDone = checkbox[2].toLowerCase() === "x";
      this.activeListIndent = indent + "    ";
      const icon = tint(isDone ? theme.success : theme.accent, isDone ? glyphs.success : glyphs.bulletOpen);
      const text = isDone ? pc.dim(pc.strikethrough(this.formatInline(checkbox[3]))) : this.formatInline(checkbox[3]);
      return `${indent}  ${icon} ${text}`;
    }

    const bullet = raw.match(/^(\s*)[-*+]\s+(.+)$/);
    if (bullet) {
      const rail = getGlyphMode() === "ascii" ? "|" : "│";
      this.activeListIndent = `${bullet[1]}  ${tint(theme.border, rail)} `;
      return `${bullet[1]}  ${tint(theme.accentBright, glyphs.bullet)} ${this.formatInline(bullet[2])}`;
    }

    if (this.activeListIndent && !raw.startsWith(" ")) {
      return `${this.activeListIndent}${this.formatInline(trimmed)}`;
    }

    return this.formatInline(raw);
  }

  /**
   * Formats inline markdown elements (code, bold, italic, links).
   */
  formatInline(text: string): string {
    if (!text) return "";

    let result = text;

    result = result.replace(/`([^`\n]+)`/g, (_, code) => pc.cyan(code));

    result = result.replace(/\*\*([^*\n]+)\*\*/g, (_, b) => pc.bold(b));
    result = result.replace(/__([^\n_]+)__/g, (_, b) => pc.bold(b));

    result = result.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, (_, i) => pc.italic(i));
    result = result.replace(/(?<!_)_([^\n_]+)_(?!_)/g, (_, i) => pc.italic(i));

    result = result.replace(/~~([^~\n]+)~~/g, (_, s) => pc.strikethrough(s));

    result = result.replace(
      /\[([^\]\n]+)\]\(([^)\n]+)\)/g,
      (_, t, url) => `${pc.underline(pc.cyan(t))} ${pc.dim(`(${url})`)}`
    );

    return result;
  }

  /**
   * Returns visible terminal cell width by stripping ANSI escapes and markdown markup,
   * accurately accounting for full-width characters and emojis.
   */
  visibleLength(str: string): number {
    const stripped = str
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    return cellWidth(stripped);
  }

  /**
   * Pads formatted text with trailing spaces to match target visible terminal cell width.
   */
  padCell(formatted: string, targetWidth: number): string {
    let fitted = formatted;
    let vLen = this.visibleLength(fitted);
    if (vLen > targetWidth) {
      fitted = truncateCells(fitted, targetWidth);
      vLen = this.visibleLength(fitted);
    }
    const pad = Math.max(0, targetWidth - vLen);
    return fitted + " ".repeat(pad);
  }
}
