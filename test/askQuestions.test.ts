import test from "node:test";
import assert from "node:assert/strict";
import { createAskQuestionsTool } from "../src/tools/askQuestions";
import { validateQuestions } from "../src/core/questions";
import { attackCommandFromAnswers } from "../src/cli/components/questions/attackQuestions";

const questions = [{ id: "method", title: "Which method?", options: [{ label: "Read", value: "GET" }, { label: "Write", value: "POST" }] }, { id: "reason", title: "Why?", allowCustom: true }];

test("model question tool waits for typed operator answers and returns structured values", async () => {
  const tool = createAskQuestionsTool(async (asked) => {
    assert.deepEqual(asked.map((q) => q.id), ["method", "reason"]);
    return { method: "POST", reason: "update my fixture" };
  });
  const result = await tool.execute({ questions });
  assert.deepEqual(JSON.parse(typeof result === "string" ? result : result.output), { answers: { method: "POST", reason: "update my fixture" } });
});

test("question tool refuses invented options, invalid shapes and headless execution", async () => {
  const tool = createAskQuestionsTool(async () => ({ method: "DELETE", reason: "guess" }));
  assert.match(String(await tool.execute({ questions })), /Error: answer must match an option/);
  assert.match(String(await tool.execute({ questions: [{ id: "x", title: "" }] })), /Error: question title/);
  assert.match(String(await createAskQuestionsTool().execute({ questions })), /interactive question UI is unavailable/);
  assert.throws(() => validateQuestions([{ id: "a", title: "first" }, { id: "a", title: "second" }]), /unique/);
});

test("attack setup maps explicit choices to an executable scoped command", () => {
  assert.equal(attackCommandFromAnswers({ target: "localhost", methods: "GET,HEAD,POST", rps: "3", days: "7", private: "yes" }), "/attack localhost --methods GET,HEAD,POST --rps 3 --days 7 --allow-private");
  assert.throws(() => attackCommandFromAnswers({ target: "a b", methods: "GET", rps: "1", days: "1" }), /target/);
});
