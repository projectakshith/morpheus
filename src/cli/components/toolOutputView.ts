import { sanitizeOutputLine, wrapCells } from "../../display/cells";
import type { ThreadStep } from "../../core/thread";

export interface OutputRow {
  kind: "section" | "key" | "text" | "error";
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
    const value = typeof raw === "string" ? raw : JSON.stringify(raw) ?? String(raw);
    const prefix = `${key}  `;
    for (const [index, part] of wrapCells(value || " ", Math.max(8, width - prefix.length)).entries()) {
      rows.push({ kind: "key", text: index ? " ".repeat(prefix.length) : prefix, value: part });
    }
  }
  rows.push({ kind: "section", text: step.isRunning ? "RESPONSE · running" : step.isError ? "RESPONSE · failed" : "RESPONSE · complete" });
  const output = step.output ?? step.outputPreview?.join("\n") ?? (step.isRunning ? "Waiting for tool output…" : "(no output)");
  rows.push(...records(output, width, Boolean(step.isError)));
  return rows;
}
