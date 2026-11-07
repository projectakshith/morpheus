import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "ink";
import { UsageFooter, UsageFooterContent, remainingPercent, quotaSummary, quotaWindowValues, contextUsageText } from "../src/cli/components/UsageFooter";

test("quota percentages preserve zero and reject absent or invalid accounting", () => {
  assert.equal(remainingPercent(0), "100%");
  assert.equal(remainingPercent("75%"), "25%");
  assert.equal(remainingPercent(100), "0%");
  for (const value of [null, undefined, "", "unknown", -1, 101, Infinity]) {
    assert.equal(remainingPercent(value), null);
  }
  assert.equal(quotaSummary("codex"), "quota: unavailable");
  assert.equal(quotaSummary("claude"), "quota: waiting for Claude usage data");
  assert.equal(quotaSummary("antigravity"), "quota: not exposed by Neo");
  const clean = (provider: string, details: Record<string, unknown>) => quotaSummary(provider, details).replace(/\s+/g, " ").trim();
  assert.equal(clean("antigravity", { fiveHourUsedPercent: "1%", weeklyUsedPercent: "0%" }), "5h 99% left · weekly 100% left");
  assert.equal(clean("claude", { fiveHourUsedPercent: "0%", weeklyUsedPercent: "5%" }), "5h 100% left · weekly 95% left");
  assert.equal(clean("codex", { fiveHourUsedPercent: 0, weeklyUsedPercent: "80" }), "5h 100% left · weekly 20% left");
  const quotaDetails = {
    fiveHourUsedPercent: 1,
    weeklyUsedPercent: 0,
  };
  assert.equal(quotaSummary("codex", quotaDetails).replace(/\s+/g, " ").trim(), "5h 99% left · weekly 100% left");
  assert.equal(quotaSummary("codex", { fiveHourUsedPercent: 1, weeklyUsedPercent: 0 }), quotaSummary("codex", quotaDetails));
  assert.equal(quotaSummary("openrouter", { limit: null, usage: 0 }), "quota: unavailable");
  assert.equal(quotaSummary("openrouter", { limit: 10, usage: 3 }), "credit $7.00 left");
});

test("quota labels stay in place when percentages change", () => {
  const before = quotaSummary("codex", { fiveHourUsedPercent: 0, weeklyUsedPercent: 0 });
  const after = quotaSummary("codex", { fiveHourUsedPercent: 99.9, weeklyUsedPercent: 72.3 });
  assert.equal(before.indexOf("5h"), after.indexOf("5h"));
  assert.equal(before.indexOf("weekly"), after.indexOf("weekly"));
});

test("quota reset values animate in fixed five hour and weekly slots", () => {
  const details = {
    fiveHourUsedPercent: "1%",
    fiveHourResetsAt: "2026-11-07T17:28:00Z",
    weeklyUsedPercent: "0%",
    weeklyResetsAt: "2026-11-14T12:30:00Z",
  };
  const remaining = quotaWindowValues(details, false);
  const resets = quotaWindowValues(details, true);
  assert.deepEqual(remaining.map(({ label }) => label), ["5h", "weekly"]);
  assert.deepEqual(resets.map(({ label }) => label), ["5h", "weekly"]);
  assert.deepEqual(remaining.map(({ width }) => width), resets.map(({ width }) => width));
  assert.match(remaining[0].value, /99% left/);
  assert.match(resets[0].value, /↻/);
  assert.match(resets[1].value, /↻/);
});

test("footer shows session totals and measured peak context below the composer", () => {
  const output = renderToString(React.createElement(UsageFooter, {
    model: "local/test", isLocal: true, width: 80, height: 2,
    usage: { promptTokens: 1200, completionTokens: 300, totalTokens: 1500, peakContextTokens: 1000, contextLimit: 10000, reported: true },
  }), { columns: 80 });
  assert.match(output, /↑ 1\.2k  ↓ 300/);
  assert.match(output, /peak context 1k\/10k \(10%\)/);
  assert.match(output, /quota: local/);
  assert.equal(output.split("\n").length, 2);
});

test("unreported token counts are never presented as real zero usage", () => {
  const output = renderToString(React.createElement(UsageFooter, {
    model: "local/test", isLocal: true, width: 140, height: 1,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, reported: false },
  }), { columns: 140 });
  assert.match(output, /↑ —  ↓ —/);
  assert.equal(output.split("\n").length, 1);
});

test("wide footer centers quotas between token totals and peak context", () => {
  const output = renderToString(React.createElement(UsageFooterContent, {
    sent: "1.2k", received: "300", context: "1k/10k (10%)", quota: "5h 84% left · weekly 97% left", width: 160, height: 1,
  }), { columns: 160 });
  assert.ok(output.startsWith("  ↑ 1.2k"));
  assert.match(output, /5h 84% left   weekly 97% left/);
  assert.ok(output.indexOf("5h") > output.indexOf("↓"));
  assert.ok(output.indexOf("5h") < output.indexOf("peak context"));
});

test("context starts at zero with the selected model maximum and updates on model switches", () => {
  assert.equal(contextUsageText("codex/gpt-6-luna"), "0k/128k (0%)");
  assert.equal(contextUsageText("claude/claude-haiku-4-5"), "0k/200k (0%)");
  const usage = { promptTokens: 1000, completionTokens: 100, totalTokens: 1100, peakContextTokens: 1000, contextLimit: 128000 };
  assert.equal(contextUsageText("claude/claude-sonnet-5", usage), "1k/1M (0%)");
  assert.equal(contextUsageText("custom", usage), "1k/128k (1%)");
  assert.equal(contextUsageText("custom"), "0k/—");
});
