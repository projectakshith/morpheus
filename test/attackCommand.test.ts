import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { CommandContext } from "../src/commands/types";
import type { Thread } from "../src/core/thread";
import { attackCommand, normalCommand } from "../src/commands/attack";
import { createEngagement, loadEngagement, saveEngagement } from "../src/core/engagement";
import {
  deactivateSecuritySession,
  getSecuritySession,
} from "../src/core/securitySession";

function makeCtx(cwd: string) {
  const threads: Thread[] = [];
  let history: string[] = [];
  let currentModel = "test";
  const startedTurns: string[] = [];
  const taskObjectives: Array<{ objective: string; nextSteps: string[] }> = [];
  const ctx = {
    taskText: "/attack",
    cwd,
    baseURL: "",
    get currentModel() {
      return currentModel;
    },
    setCurrentModel: (model: string) => {
      currentModel = model;
    },
    setIsModelSelectorOpen: () => {},
    setThreads: (action: Thread[] | ((prev: Thread[]) => Thread[])) => {
      const next = typeof action === "function" ? action(threads) : action;
      threads.splice(0, threads.length, ...next);
    },
    setPromptHistory: (action: string[] | ((prev: string[]) => string[])) => {
      const next = typeof action === "function" ? action(history) : action;
      history = next;
    },
    threadsCount: 0,
    startTurn: (prompt: string) => startedTurns.push(prompt),
    setTaskObjective: (objective: string, nextSteps: string[] = []) => taskObjectives.push({ objective, nextSteps }),
  } as unknown as CommandContext;
  return { ctx, threads, startedTurns, taskObjectives, currentModel: () => currentModel };
}

async function withDir(run: (dir: string) => Promise<void>) {
  deactivateSecuritySession();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "morpheus-attack-"));
  try {
    await run(dir);
  } finally {
    deactivateSecuritySession();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("bare /attack enters attack mode without a scope", async () => {
  await withDir(async (dir) => {
    const { ctx, threads } = makeCtx(dir);
    assert.equal(await attackCommand.execute("/attack", ctx), true);
    assert.equal(getSecuritySession().active, true);
    assert.equal(getSecuritySession().target, undefined);
    assert.match(threads[0].response, /attack mode active/);
    assert.match(threads[0].response, /No scope yet/);
    assert.equal(await loadEngagement(dir), null);
  });
});

test("bare /attack does not resume a prior workspace engagement", async () => {
  await withDir(async (dir) => {
    const { ctx, threads } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu", ctx);
    await normalCommand.execute("/normal", ctx);
    await attackCommand.execute("/attack", ctx);
    assert.equal(getSecuritySession().active, true);
    assert.equal(getSecuritySession().target, undefined);
    assert.doesNotMatch(threads.at(-1)?.response ?? "", /resumed/);
    assert.ok(await loadEngagement(dir), "workspace scope remains available for explicit status inspection");
  });
});

test("/attack with a target records scope and starts a default assessment without repetition", async () => {
  await withDir(async (dir) => {
    const { ctx, threads, startedTurns, taskObjectives } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu", ctx);
    assert.equal(getSecuritySession().active, true);
    assert.equal(getSecuritySession().target, "example.edu");
    assert.match(threads[0].response, /attack mode armed/);
    assert.match(threads[0].response, /Assessment started/);
    assert.doesNotMatch(threads[0].response, /Next: describe the target/);
    assert.equal(startedTurns.length, 1);
    assert.match(startedTurns[0], /Assess example\.edu/);
    assert.equal(taskObjectives[0].objective, startedTurns[0]);
    assert.equal((await loadEngagement(dir))?.authorizedBy, "operator-declared via /attack");
  });
});

test("/attack with a target and authorization writes the scope", async () => {
  await withDir(async (dir) => {
    const { ctx } = makeCtx(dir);
    await attackCommand.execute("/attack http://localhost:3000 --auth ENG-1 --rps 3 --allow-private", ctx);
    assert.equal(getSecuritySession().active, true);
    assert.equal(getSecuritySession().target, "localhost");
    const scope = await loadEngagement(dir);
    assert.deepEqual(scope?.allowedHosts, ["localhost"]);
    assert.deepEqual(scope?.allowedMethods, ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
    assert.equal(scope?.autonomy, "unrestricted");
    assert.equal(scope?.maxRequestsPerSecond, 3);
    assert.equal(scope?.allowPrivateTargets, true);
  });
});

test("/attack status does not activate an expired saved scope", async () => {
  await withDir(async (dir) => {
    const expired = createEngagement(
      { target: "example.edu", authorizedBy: "ENG-1", days: 1 },
      new Date("2020-01-01T00:00:00.000Z"),
    );
    await saveEngagement(expired, dir);
    const { ctx, threads } = makeCtx(dir);
    await attackCommand.execute("/attack status", ctx);
    assert.equal(getSecuritySession().active, true);
    assert.equal(getSecuritySession().target, undefined);
    assert.match(threads[0].response, /expired/);
    assert.match(threads[0].response, /without network scope/);
  });
});

test("/attack routes to a dedicated model and /normal restores the previous one", async () => {
  await withDir(async (dir) => {
    const { ctx, currentModel } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu --auth ENG-1 --model attack-model", ctx);
    assert.equal(currentModel(), "attack-model");
    assert.equal(getSecuritySession().model, "attack-model");
    assert.equal(getSecuritySession().previousModel, "test");
    await normalCommand.execute("/normal", ctx);
    assert.equal(currentModel(), "test");
    assert.equal(getSecuritySession().model, undefined);
    assert.equal(getSecuritySession().previousModel, undefined);
  });
});

test("/attack probe starts and retains an autonomous objective", async () => {
  await withDir(async (dir) => {
    const { ctx, threads, startedTurns, taskObjectives } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu", ctx);
    await attackCommand.execute("/attack probe", ctx);
    assert.equal(taskObjectives.length, 2);
    assert.equal(taskObjectives[1].objective, startedTurns[1]);
    assert.deepEqual(taskObjectives[1].nextSteps, ["Execute Layer 1 reconnaissance mapping", "Continue with the next highest-value in-scope check"]);
    assert.equal(startedTurns.length, 2);
    assert.match(startedTurns[1], /Probe example\.edu/);
    assert.match(startedTurns[1], /continue autonomously/);
    assert.match(threads.at(-1)?.response ?? "", /Execution started/);
    assert.doesNotMatch(threads.at(-1)?.response ?? "", /instruct the agent/i);
  });
});

test("/attack drill starts the supplied goal without another instruction", async () => {
  await withDir(async (dir) => {
    const { ctx, startedTurns, taskObjectives } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu", ctx);
    await attackCommand.execute("/attack drill --goal verify-access", ctx);
    assert.equal(taskObjectives.length, 2);
    assert.equal(taskObjectives[1].objective, startedTurns[1]);
    assert.deepEqual(taskObjectives[1].nextSteps, ["Formulate a falsifiable attack hypothesis", "Run the primary probe with a negative control"]);
    assert.equal(startedTurns.length, 2);
    assert.match(startedTurns[1], /verify-access/);
    assert.match(startedTurns[1], /continuing autonomously/);
  });
});

test("/normal leaves a manual model switch alone", async () => {
  await withDir(async (dir) => {
    const { ctx, currentModel } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu --auth ENG-1 --model attack-model", ctx);
    ctx.setCurrentModel("manual-model");
    await normalCommand.execute("/normal", ctx);
    assert.equal(currentModel(), "manual-model");
  });
});

test("/normal clears attack mode but keeps the scope file", async () => {
  await withDir(async (dir) => {
    const { ctx } = makeCtx(dir);
    await attackCommand.execute("/attack example.edu --auth ENG-1", ctx);
    await normalCommand.execute("/normal", ctx);
    assert.equal(getSecuritySession().active, false);
    assert.ok(await loadEngagement(dir));
  });
});
