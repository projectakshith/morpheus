import test from "node:test";
import assert from "node:assert/strict";
import { layoutInputRows, MAX_INPUT_ROWS } from "../src/cli/utils/inputLayout";

test("layoutInputRows splits explicit newlines and tracks cursor row", () => {
  const res = layoutInputRows("first\nsecond\nthird", 7, 40);
  assert.equal(res.rows.length, 3);
  assert.equal(res.visibleRowCount, 3);
  assert.equal(res.cursorRow, 1);
  assert.equal(res.rows[1].units[1].isCursor, true);
  assert.equal(res.rows[1].units[1].text, "e");
});

test("layoutInputRows soft-wraps long lines and caps visible rows at MAX_INPUT_ROWS with scroll", () => {
  const long = "a".repeat(25); // 3 rows at width 10 (10 + 10 + 5)
  const manyLines = `${long}\nline4\nline5\nline6`;
  const res = layoutInputRows(manyLines, manyLines.length, 10);
  assert.equal(res.rows.length, 6);
  assert.equal(res.visibleRowCount, MAX_INPUT_ROWS);
  assert.equal(res.cursorRow, 5);
  assert.equal(res.scrollRow, 1);
  assert.equal(res.rows[5].hasCursorEnd, true);
});
