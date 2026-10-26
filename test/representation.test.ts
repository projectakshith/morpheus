import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentContext } from "../src/core/types";
import {
  formatRepresentationBlock,
  resolveRepresentationStyle
} from "../src/core/representation";
import { buildSystemPrompt } from "../src/core/context";
import {
  loadRepresentationStyle,
  saveRepresentationStyle
} from "../src/core/userSettings";

test("off emits no representation block", () => {
  assert.equal(formatRepresentationBlock("off"), "");
});

test("ste80 carries output rules without task framing", () => {
  const block = formatRepresentationBlock("ste80");
  assert.match(block, /<representation mode="ste80">/);
  assert.match(block, /STE-80/);
  assert.match(block, /active voice/);
  assert.match(block, /Do not rewrite code/);
  assert.doesNotMatch(block, /goal, scope, constraints/);
});

test("hybrid adds task framing and normative language", () => {
  const block = formatRepresentationBlock("hybrid");
  assert.match(block, /<representation mode="hybrid">/);
  assert.match(block, /goal, scope, constraints, acceptance, stop/);
  assert.match(block, /MUST, SHOULD, and MAY/);
  assert.match(block, /presentation and task framing only/);
});

test("security mode defaults to hybrid and coding mode defaults to off", () => {
  assert.equal(resolveRepresentationStyle(true), "hybrid");
  assert.equal(resolveRepresentationStyle(false), "off");
  assert.equal(resolveRepresentationStyle(true, "off"), "off");
  assert.equal(resolveRepresentationStyle(false, "ste80"), "ste80");
});

test("the system prompt includes the configured representation block", () => {
  const base: AgentContext = {
    cwd: "/tmp/work",
    isGit: false,
    platform: "darwin",
    date: "2026-01-01",
    representation: "hybrid"
  };
  const prompt = buildSystemPrompt(base);
  assert.match(prompt, /<representation mode="hybrid">/);
  assert.match(prompt, /STE-80/);
  const off = buildSystemPrompt({ ...base, representation: "off" });
  assert.doesNotMatch(off, /<representation/);
  const securityDefault = buildSystemPrompt({
    ...base,
    mode: "security",
    representation: undefined
  });
  assert.match(securityDefault, /<representation mode="hybrid">/);
});

test("representation style persists without damaging other settings", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-style-"));
  const filePath = path.join(dir, "config.json");
  await fs.writeFile(filePath, JSON.stringify({ theme: "morpheus", unrelated: true }));

  assert.equal(loadRepresentationStyle(filePath), undefined);
  await saveRepresentationStyle("ste80", filePath);
  assert.equal(loadRepresentationStyle(filePath), "ste80");

  const saved = JSON.parse(await fs.readFile(filePath, "utf8"));
  assert.equal(saved.theme, "morpheus");
  assert.equal(saved.unrelated, true);

  await fs.writeFile(filePath, JSON.stringify({ representationStyle: "invalid" }));
  assert.equal(loadRepresentationStyle(filePath), undefined);
  await fs.rm(dir, { recursive: true, force: true });
});
