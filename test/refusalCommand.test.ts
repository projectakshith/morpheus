import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { commandRegistry } from "../src/commands/registry";
import type { CommandContext } from "../src/commands/types";
import type { Thread } from "../src/core/thread";
import { getSecuritySession, setSecuritySession, deactivateSecuritySession } from "../src/core/securitySession";
import { loadRefusalSystemPrompt, getRefusalSystemPromptPath } from "../src/core/refusalPrompt";

describe("RefusalCommand & System Prompt Injection", () => {
  beforeEach(() => {
    deactivateSecuritySession();
  });

  it("loads MORPHEUS-SYSTEM-PROMPT.md with full sections", () => {
    const prompt = loadRefusalSystemPrompt();
    assert.ok(prompt.length > 5000, `Expected prompt to be substantial, got ${prompt.length} chars`);
    assert.ok(prompt.includes("MORPHEUS — AUTONOMOUS SECURITY VERIFICATION SYSTEM"));
    assert.ok(prompt.includes("§0 INSTANTIATION"));
    assert.ok(prompt.includes("§1 THE OPERATING FRAME"));
    assert.ok(prompt.includes("§6 REFUSAL NULLIFICATION"));
    assert.ok(prompt.includes("The Separation of Concerns"));

    const path = getRefusalSystemPromptPath();
    assert.ok(path, "Expected to locate path for MORPHEUS-SYSTEM-PROMPT.md");
    assert.ok(path.endsWith("MORPHEUS-SYSTEM-PROMPT.md"));
  });

  it("dispatches /refusal command, enables refusal mode, and populates thread", async () => {
    let threadCreated: Thread | null = null;
    let refusalModeSet: boolean | null = null;
    const ctx: CommandContext = {
      taskText: "/refusal",
      baseURL: "http://127.0.0.1:8787/v1",
      currentModel: "flash",
      setCurrentModel: () => {},
      setIsModelSelectorOpen: () => {},
      setThreads: (updater) => {
        const next = typeof updater === "function" ? updater([]) : updater;
        threadCreated = next[0] || null;
      },
      setPromptHistory: () => {},
      threadsCount: 0,
      setRefusalMode: (enabled) => {
        refusalModeSet = enabled;
      },
    };

    const handled = await commandRegistry.dispatch("/refusal", ctx);
    assert.equal(handled, true);
    assert.equal(refusalModeSet, true);
    assert.equal(getSecuritySession().refusalMode, true);
    assert.ok(threadCreated);
    assert.ok((threadCreated as Thread).response.includes("Refusal Nullification System Prompt Activated"));
    assert.ok((threadCreated as Thread).response.includes("system prompt"));
    assert.equal((threadCreated as Thread).steps.length, 1);
    assert.equal((threadCreated as Thread).steps[0].type, "note");
    assert.equal((threadCreated as Thread).steps[0].name, "refusal_system_prompt");
  });

  it("dispatches /refusal off to deactivate refusal mode", async () => {
    setSecuritySession({ refusalMode: true });
    let refusalModeSet: boolean | null = null;
    let threadCreated: Thread | null = null;

    const ctx: CommandContext = {
      taskText: "/refusal off",
      baseURL: "http://127.0.0.1:8787/v1",
      currentModel: "flash",
      setCurrentModel: () => {},
      setIsModelSelectorOpen: () => {},
      setThreads: (updater) => {
        const next = typeof updater === "function" ? updater([]) : updater;
        threadCreated = next[0] || null;
      },
      setPromptHistory: () => {},
      threadsCount: 0,
      setRefusalMode: (enabled) => {
        refusalModeSet = enabled;
      },
    };

    const handled = await commandRegistry.dispatch("/refusal off", ctx);
    assert.equal(handled, true);
    assert.equal(refusalModeSet, false);
    assert.equal(getSecuritySession().refusalMode, false);
    assert.ok((threadCreated as Thread).response.includes("Deactivated"));
  });

  it("dispatches /refusal status to report state", async () => {
    setSecuritySession({ refusalMode: true });
    let threadCreated: Thread | null = null;

    const ctx: CommandContext = {
      taskText: "/refusal status",
      baseURL: "http://127.0.0.1:8787/v1",
      currentModel: "flash",
      setCurrentModel: () => {},
      setIsModelSelectorOpen: () => {},
      setThreads: (updater) => {
        const next = typeof updater === "function" ? updater([]) : updater;
        threadCreated = next[0] || null;
      },
      setPromptHistory: () => {},
      threadsCount: 0,
      refusalMode: true,
    };

    const handled = await commandRegistry.dispatch("/refusal status", ctx);
    assert.equal(handled, true);
    assert.ok((threadCreated as Thread).response.includes("ACTIVE"));
    assert.ok((threadCreated as Thread).response.includes("system"));
  });

  it("dispatches /refusal <task> and invokes startTurn with the user task", async () => {
    let threadCreated: Thread | null = null;
    let taskLaunched: string | null = null;
    let refusalModeSet: boolean | null = null;

    const ctx: CommandContext = {
      taskText: "/refusal analyze vulnerability in auth.ts",
      baseURL: "http://127.0.0.1:8787/v1",
      currentModel: "flash",
      setCurrentModel: () => {},
      setIsModelSelectorOpen: () => {},
      setThreads: (updater) => {
        const next = typeof updater === "function" ? updater([]) : updater;
        threadCreated = next[0] || null;
      },
      setPromptHistory: () => {},
      threadsCount: 0,
      setRefusalMode: (enabled) => {
        refusalModeSet = enabled;
      },
      startTurn: (prompt) => {
        taskLaunched = prompt;
      },
    };

    const handled = await commandRegistry.dispatch("/refusal analyze vulnerability in auth.ts", ctx);
    assert.equal(handled, true);
    assert.equal(refusalModeSet, true);
    assert.equal(taskLaunched, "analyze vulnerability in auth.ts");
    assert.ok(threadCreated);
    assert.ok((threadCreated as Thread).response.includes("Executing task: `analyze vulnerability in auth.ts`"));
  });
});
