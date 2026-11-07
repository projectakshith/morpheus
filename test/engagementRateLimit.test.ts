import assert from "node:assert/strict";
import test from "node:test";
import { clearEngagementRateLimit, waitForEngagementRequest } from "../src/core/engagementRateLimit";

test("all tools reserve sequential request slots for one engagement", async () => {
  const engagementId = `rate-test-${crypto.randomUUID()}`;
  clearEngagementRateLimit(engagementId);
  let now = 10_000;
  const waits: number[] = [];
  const clock = {
    now: () => now,
    sleep: async (milliseconds: number) => {
      waits.push(milliseconds);
      now += milliseconds;
    },
  };

  await waitForEngagementRequest(engagementId, 2, undefined, clock);
  await waitForEngagementRequest(engagementId, 2, undefined, clock);
  await waitForEngagementRequest(engagementId, 2, undefined, clock);

  assert.deepEqual(waits, [500, 500]);
  clearEngagementRateLimit(engagementId);
});

test("cancelled engagement requests do not wait or dispatch", async () => {
  const engagementId = `rate-cancel-${crypto.randomUUID()}`;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(waitForEngagementRequest(engagementId, 1, controller.signal), /cancelled/);
  clearEngagementRateLimit(engagementId);
});
