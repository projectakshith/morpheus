import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "ink";
import { TiltedLoadingBar, OscillatingTiltedBar, CyberPulse } from "../src/cli/components/CyberPulse";
import { setGlyphMode } from "../src/cli/glyphs";

test("TiltedLoadingBar renders tilted segmented blocks (▰ and ▱) with percentage", () => {
  setGlyphMode("unicode");
  const output = renderToString(
    React.createElement(TiltedLoadingBar, {
      segments: 20,
      progress: 0.5,
      showPercent: true,
      animated: false,
    })
  );

  // At 50% of 20 segments, 10 filled ▰ and 10 hollow ▱
  assert.ok(output.includes("▰"), "Should contain solid tilted blocks ▰");
  assert.ok(output.includes("▱"), "Should contain hollow tilted blocks ▱");
  assert.match(output, /50%/, "Should display 50% readout");

  const filledCount = (output.match(/▰/g) || []).length;
  const emptyCount = (output.match(/▱/g) || []).length;
  assert.equal(filledCount, 10, "Should have 10 filled tilted segments");
  assert.equal(emptyCount, 10, "Should have 10 empty tilted segments");
});

test("OscillatingTiltedBar renders sweeping tilted segments inside thinking space with dynamic text", () => {
  setGlyphMode("unicode");
  const output = renderToString(
    React.createElement(OscillatingTiltedBar, {
      width: 14,
      blockWidth: 4,
      label: "reasoning (1.2s)...",
    })
  );

  assert.ok(output.includes("▰"), "Should contain solid tilted blocks ▰");
  assert.ok(output.includes("▱"), "Should contain hollow tilted blocks ▱");
  assert.ok(output.includes("reasoning (1.2s)..."), "Should display text beside the oscillating bar");
  const filledCount = (output.match(/▰/g) || []).length;
  assert.equal(filledCount, 4, "Should have 4 filled oscillating segments");
});

test("TiltedLoadingBar renders ASCII fallback when glyph mode is ascii", () => {
  setGlyphMode("ascii");
  const output = renderToString(
    React.createElement(TiltedLoadingBar, {
      segments: 10,
      progress: 0.4,
      showPercent: true,
      animated: false,
    })
  );

  assert.ok(output.includes("/"), "Should contain slash / in ascii mode");
  assert.ok(output.includes("-"), "Should contain dash - in ascii mode");
  assert.match(output, /40%/, "Should display 40% readout");

  // Restore glyph mode
  setGlyphMode("unicode");
});

test("CyberPulse serves as a compact tilted loading bar", () => {
  setGlyphMode("unicode");
  const output = renderToString(
    React.createElement(CyberPulse, {
      width: 8,
      blockWidth: 3,
    })
  );

  assert.ok(output.includes("▰"), "CyberPulse should render tilted block ▰");
  assert.ok(output.includes("▱"), "CyberPulse should render hollow tilted block ▱");
});
