/* Text formatting and word wrapping utilities for CLI output */

import React from "react";
import { Text } from "ink";
import { cellWidth, stripControlChars, truncateCells, wrapCells } from "../../display/cells";
import { glyphs, getGlyphMode } from "../glyphs";
import { theme } from "../theme";

const ANSI_REGEX = /\x1b\[[0-9;]*[a-zA-Z]/g;

/**
 * Strips all ANSI escape codes from string.
 */
export function stripAnsi(str: string): string {
  return str.replace(ANSI_REGEX, "");
}

/**
 * Calculates visible width of string in terminal cells (wide glyphs count as two,
 * combining marks as zero). Delegates to the same measurement the right-hand
 * activity panel uses so both halves of the screen agree on row widths.
 */
export function visibleLength(str: string): number {
  return cellWidth(str);
}

/**
 * Extracts active ANSI style codes from text.
 * When a line wraps, these active styles should be carried over to the next line.
 */
function extractActiveAnsi(text: string): string {
  const matches = text.match(ANSI_REGEX);
  if (!matches) return "";

  let activeCodes: string[] = [];
  for (const code of matches) {
    if (code === "\x1b[0m") {
      activeCodes = [];
    } else if (code === "\x1b[39m") {
      activeCodes = activeCodes.filter((c) => !c.match(/^\x1b\[(3[0-7]|9[0-7]|38)/));
    } else if (code === "\x1b[49m") {
      activeCodes = activeCodes.filter((c) => !c.match(/^\x1b\[(4[0-7]|10[0-7]|48)/));
    } else if (code === "\x1b[22m") {
      activeCodes = activeCodes.filter((c) => c !== "\x1b[1m" && c !== "\x1b[2m");
    } else if (code === "\x1b[23m") {
      activeCodes = activeCodes.filter((c) => c !== "\x1b[3m");
    } else if (code === "\x1b[24m") {
      activeCodes = activeCodes.filter((c) => c !== "\x1b[4m");
    } else {
      activeCodes.push(code);
    }
  }
  return activeCodes.join("");
}

/**
 * Determines appropriate hanging indent for wrapped lines.
 */
function getHangingIndent(firstLine: string): string {
  const clean = stripAnsi(firstLine);
  const marker = clean.match(/^(\s*)(\S+)\s+/);
  if (marker && marker[2] === glyphs.bullet) {
    const rail = getGlyphMode() === "ascii" ? "|" : "│";
    return `${marker[1]}${theme.ansiFg(theme.border, rail)} `;
  }
  const bulletTagMatch = clean.match(/^(\s*[•◇\-*+]\s+(?:\[[^\]]+\]\s+)?)/);
  if (bulletTagMatch) {
    return " ".repeat(bulletTagMatch[1].length);
  }
  const numTagMatch = clean.match(/^(\s*\d+\.\s+(?:\[[^\]]+\]\s+)?)/);
  if (numTagMatch) {
    return " ".repeat(numTagMatch[1].length);
  }
  const railMatch = clean.match(/^(\s*)([│|])\s+/);
  if (railMatch) {
    return `${railMatch[1]}${theme.ansiFg(theme.border, railMatch[2])} `;
  }
  if (/^\s*\[[^\]]+\]\s+/.test(clean)) {
    const match = clean.match(/^(\s*\[[^\]]+\]\s+)/);
    return " ".repeat(match ? match[1].length : 4);
  }
  const leadingSpace = clean.match(/^(\s+)/);
  if (leadingSpace) {
    return leadingSpace[1];
  }
  return "";
}

/**
 * ANSI-aware word wrapping with automatic hanging indentation for structured CLI text.
 */
export interface TextSelectionRange {
  pane: "left" | "right";
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export function extractPlainText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return stripAnsi(String(node));
  if (Array.isArray(node)) return node.map(extractPlainText).join("");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode } | undefined;
    return props?.children !== undefined ? extractPlainText(props.children) : "";
  }
  return "";
}

export function renderLineWithSelection(
  node: React.ReactNode,
  rowIdx: number,
  pane: "left" | "right",
  selection: TextSelectionRange | null | undefined,
): React.ReactNode {
  if (!selection || selection.pane !== pane || rowIdx < selection.startRow || rowIdx > selection.endRow) {
    return node;
  }
  const raw = extractPlainText(node).trimEnd();
  if (!raw) return node;
  const start = rowIdx === selection.startRow ? Math.min(raw.length, Math.max(0, selection.startCol)) : 0;
  const end = rowIdx === selection.endRow ? Math.min(raw.length, Math.max(start, selection.endCol + 1)) : raw.length;
  if (start >= end) return node;
  return React.createElement(
    Text,
    { wrap: "truncate-end" },
    raw.slice(0, start),
    React.createElement(
      Text,
      { backgroundColor: theme.accent, color: theme.bg },
      raw.slice(start, end)
    ),
    raw.slice(end)
  );
}

export function wrapLine(text: string, maxWidth: number, customIndent?: string): string[] {
  text = stripControlChars(text);
  if (visibleLength(text) <= maxWidth) return [text];

  const hangingIndent = customIndent !== undefined ? customIndent : getHangingIndent(text);
  const hangingIndentVisLen = visibleLength(hangingIndent);

  const leadingMatch = text.match(/^(\s+)/);
  const leading = leadingMatch ? leadingMatch[1] : "";
  const trimmedText = text.slice(leading.length);

  const words = trimmedText.split(" ");
  const lines: string[] = [];
  let current = leading;
  let currentVisLen = visibleLength(leading);
  let isFirstWordOnLine = true;

  for (const word of words) {
    const wordVisLen = visibleLength(word);

    if (wordVisLen > maxWidth && maxWidth >= 4) {
      if (!isFirstWordOnLine && current && current !== leading) {
        const activeAnsi = extractActiveAnsi(current);
        lines.push(activeAnsi ? current + "\x1b[0m" : current);
        current = hangingIndent + activeAnsi;
        currentVisLen = hangingIndentVisLen;
        isFirstWordOnLine = true;
      }
      const chunkWidth = Math.max(4, maxWidth - (isFirstWordOnLine ? currentVisLen : hangingIndentVisLen));
      const parts = wrapCells(stripAnsi(word), chunkWidth);
      const activeAnsi = extractActiveAnsi(current);
      for (let pi = 0; pi < parts.length; pi++) {
        const part = activeAnsi ? `${activeAnsi}${parts[pi]}\x1b[0m` : parts[pi];
        if (pi < parts.length - 1) {
          lines.push((pi === 0 ? current : hangingIndent) + part);
        } else {
          current = (pi === 0 ? current : hangingIndent) + part;
          currentVisLen = visibleLength(current);
          isFirstWordOnLine = false;
        }
      }
      continue;
    }

    if (isFirstWordOnLine) {
      current += word;
      currentVisLen += wordVisLen;
      isFirstWordOnLine = false;
    } else if (currentVisLen + 1 + wordVisLen <= maxWidth) {
      current += " " + word;
      currentVisLen += 1 + wordVisLen;
    } else {
      const activeAnsi = extractActiveAnsi(current);
      if (activeAnsi) {
        lines.push(current + "\x1b[0m");
        current = hangingIndent + activeAnsi + word;
      } else {
        lines.push(current);
        current = hangingIndent + word;
      }
      currentVisLen = hangingIndentVisLen + wordVisLen;
      isFirstWordOnLine = false;
    }
  }

  if (current && current !== leading) {
    lines.push(current);
  }

  return lines;
}
