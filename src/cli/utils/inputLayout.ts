import { cellWidth } from "../../display/cells";

export const MAX_INPUT_ROWS = 5;
export const INPUT_IMAGE_MARKER = "\uFFFC";

export interface InputUnit {
  text: string;
  width: number;
  imageIndex?: number;
  isCursor: boolean;
}

export interface InputVisualRow {
  units: InputUnit[];
  hasCursorEnd: boolean;
}

export interface InputLayoutResult {
  rows: InputVisualRow[];
  cursorRow: number;
  visibleRowCount: number;
  scrollRow: number;
}

/**
 * Splits a single- or multi-line input buffer into wrapped visual rows
 * within `availWidth` terminal columns, preserving cursor coordinates.
 */
export function layoutInputRows(
  value: string,
  cursorPos: number,
  availWidth: number,
  maxVisibleRows: number = MAX_INPUT_ROWS
): InputLayoutResult {
  const width = Math.max(4, availWidth);
  const rows: InputVisualRow[] = [{ units: [], hasCursorEnd: false }];
  let col = 0;
  let imageIndex = 0;
  let pos = 0;
  let cursorRow = 0;
  let cursorPlaced = false;

  const pushNewRow = () => {
    rows.push({ units: [], hasCursorEnd: false });
    col = 0;
  };

  for (const char of value) {
    const isCursorHere = pos === cursorPos;
    if (char === "\n") {
      if (isCursorHere) {
        rows[rows.length - 1].hasCursorEnd = true;
        cursorRow = rows.length - 1;
        cursorPlaced = true;
      }
      pushNewRow();
      pos += char.length;
      continue;
    }

    let text: string;
    let unitWidth: number;
    let imgIdx: number | undefined;

    if (char === INPUT_IMAGE_MARKER) {
      text = ` ▣ image ${imageIndex + 1} `;
      unitWidth = text.length;
      imgIdx = imageIndex;
      imageIndex++;
    } else if (char === "\t") {
      text = "  ";
      unitWidth = 2;
    } else {
      text = char;
      unitWidth = Math.max(1, cellWidth(char));
    }

    if (col > 0 && col + unitWidth > width) {
      pushNewRow();
    }

    if (isCursorHere) {
      cursorRow = rows.length - 1;
      cursorPlaced = true;
    }

    rows[rows.length - 1].units.push({
      text,
      width: unitWidth,
      imageIndex: imgIdx,
      isCursor: isCursorHere,
    });
    col += unitWidth;
    pos += char.length;
  }

  if (!cursorPlaced && cursorPos >= value.length) {
    // If the cursor is at the end of a full row, wrap the trailing cursor onto a fresh row
    if (col >= width) {
      pushNewRow();
    }
    rows[rows.length - 1].hasCursorEnd = true;
    cursorRow = rows.length - 1;
  }

  const visibleRowCount = Math.min(maxVisibleRows, Math.max(1, rows.length));
  const maxScrollRow = Math.max(0, rows.length - visibleRowCount);
  const scrollRow = Math.min(
    maxScrollRow,
    Math.max(0, cursorRow - visibleRowCount + 1)
  );

  return {
    rows,
    cursorRow,
    visibleRowCount,
    scrollRow,
  };
}
