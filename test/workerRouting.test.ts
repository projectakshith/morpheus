import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerRoute } from "../src/provider/workerRouting";

test("workers use advertised routes and honor a model named in the task request", async t => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.pathname, "/v1/models");
    requests++;
    return Response.json({ data: [{ id: "flash" }, { id: "provider/fast" }] });
  });
  const route = createWorkerRoute("http://127.0.0.1:8787/v1", "main", "Use provider/fast for review and missing/model for implementation.");
  const [scout, reviewer] = await Promise.all([
    route({ role: "explore", task: "Read docs" }),
    route({ role: "review", task: "Review results", model: "provider/fast" }),
  ]);
  assert.equal(scout, "flash");
  assert.equal(reviewer, "provider/fast");
  assert.equal(requests, 1);
  assert.equal(await route({ role: "review", task: "Review results", model: "not-mentioned" }), undefined);
  await assert.rejects(route({ role: "implement", task: "Edit", model: "missing/model" }), /could not be verified/);
});
