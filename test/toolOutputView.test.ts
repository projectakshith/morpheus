import test from "node:test";
import assert from "node:assert/strict";
import { toolOutputRows } from "../src/cli/components/toolOutputView";

test("tool details separate request keys and JSON response", () => {
  const rows = toolOutputRows({
    id: "tool-1", type: "tool", name: "security_recon",
    args: { mode: "headers", target: "fixture.test" },
    output: '{"status":200,"headers":{"content-type":"text/plain"}}',
  }, 60);
  assert.equal(rows[0].text, "REQUEST");
  assert.ok(rows.some((row) => row.kind === "key" && row.text.startsWith("target") && row.value === "fixture.test"));
  assert.ok(rows.some((row) => row.kind === "section" && row.text === "RESPONSE · complete"));
  assert.ok(rows.some((row) => row.kind === "text" && row.text.includes('"status": 200')));
});

test("tool detail errors remain distinct and narrow values wrap", () => {
  const rows = toolOutputRows({
    id: "tool-2", type: "tool", name: "http_probe",
    args: { url: "https://fixture.test/a/long/route" },
    output: "Error: local fixture failed", isError: true,
  }, 18);
  assert.ok(rows.filter((row) => row.kind === "key").length > 1);
  assert.ok(rows.some((row) => row.kind === "section" && row.text === "RESPONSE · failed"));
  assert.ok(rows.some((row) => row.kind === "error" && row.text.includes("fixture failed")));
});

test("nested arguments are expanded into readable rows rather than compact JSON", () => {
  const rows = toolOutputRows({ id: "questions", type: "tool", name: "ask_questions", args: {
    questions: [{ id: "target", title: "What should we diagram?", options: [{ label: "Workflow", value: "workflow" }] }],
  }, output: '{"answers":{"target":"workflow"}}' }, 70);
  assert.ok(rows.some(row => row.kind === "key" && row.text === "questions"));
  assert.ok(rows.some(row => row.text.includes('"title": "What should we diagram?"')));
  assert.ok(!rows.some(row => row.value?.includes('[{"id"')));
});
