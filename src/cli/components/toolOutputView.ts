import { sanitizeOutputLine, wrapCells } from "../../display/cells";
import type { ThreadStep } from "../../core/thread";
import { MarkdownFormatter } from "../format";

export interface OutputRow {
  kind: "section" | "key" | "text" | "error" | "markdown" | "code";
  text: string;
  value?: string;
}

function records(text: string, width: number, failed: boolean): OutputRow[] {
  const clean = text.replace(/\r\n/g, "\n").split("\n").map(sanitizeOutputLine).join("\n");
  let parsed: unknown;
  try { parsed = JSON.parse(clean); } catch { parsed = undefined; }
  if (parsed !== undefined && parsed !== null && typeof parsed === "object") {
    return JSON.stringify(parsed, null, 2).split("\n").flatMap((line) =>
      wrapCells(line || " ", width).map((part) => ({ kind: failed ? "error" as const : "text" as const, text: part })));
  }
  return clean.split("\n").flatMap((line) =>
    wrapCells(line || " ", width).map((part) => ({ kind: failed ? "error" as const : "text" as const, text: part })));
}

export function toolOutputRows(step: ThreadStep, width: number): OutputRow[] {
  const rows: OutputRow[] = [{ kind: "section", text: "REQUEST" }];
  const args = Object.entries(step.args ?? {});
  if (!args.length) rows.push({ kind: "text", text: "(no arguments)" });
  for (const [key, raw] of args) {
    if (raw !== null && typeof raw === "object") {
      rows.push({ kind: "key", text: key, value: "" });
      rows.push(...records(JSON.stringify(raw), Math.max(8, width - 2), false).map(row => ({ ...row, text: `  ${row.text}` })));
    } else {
      const value = typeof raw === "string" ? raw : JSON.stringify(raw) ?? String(raw);
      const prefix = `${key}  `;
      for (const [index, part] of wrapCells(value || " ", Math.max(8, width - prefix.length)).entries()) {
        rows.push({ kind: "key", text: index ? " ".repeat(prefix.length) : prefix, value: part });
      }
    }
    rows.push({ kind: "text", text: "" });
  }
  rows.push({ kind: "section", text: step.isRunning ? "RESPONSE · running" : step.isError ? "RESPONSE · failed" : "RESPONSE · complete" });
  const output = step.output ?? step.outputPreview?.join("\n") ?? (step.isRunning ? "Waiting for tool output…" : "(no output)");
  const cleanOutput = output.replace(/\r\n/g, "\n").split("\n").map(sanitizeOutputLine).join("\n");
  const filePath = typeof step.args?.filePath === "string"
    ? step.args.filePath
    : typeof step.args?.path === "string" ? step.args.path : "";
  const isSourceRead = step.name === "read_file" && Boolean(filePath);
  let isStructured = false;
  try {
    const parsed: unknown = JSON.parse(cleanOutput);
    isStructured = parsed !== null && typeof parsed === "object";
  } catch { /* Plain text and Markdown are formatted below. */ }
  if (isSourceRead && !isStructured) {
    rows.push(...cleanOutput.split("\n").flatMap((line) =>
      wrapCells(line || " ", width).map((text) => ({ kind: step.isError ? "error" as const : "code" as const, text }))));
  } else if (isStructured) {
    rows.push(...records(cleanOutput, width, Boolean(step.isError)));
  } else if (step.isError) {
    rows.push(...cleanOutput.split("\n").flatMap((line) =>
      wrapCells(line || " ", width).map((text) => ({ kind: "error" as const, text }))));
  } else {
    const formatter = new MarkdownFormatter(Math.max(10, width));
    const formatted = cleanOutput.split("\n").flatMap((line) => formatter.processLine(line));
    formatted.push(...formatter.flush());
    rows.push(...formatted.map((text) => ({ kind: "markdown" as const, text })));
  }
  return rows;
}
