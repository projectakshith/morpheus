import assert from "node:assert/strict";
import test from "node:test";
import { clearEngagementRateLimit, getEngagementRequestCount, reserveEngagementRequest, waitForEngagementRequest } from "../src/core/engagementRateLimit";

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

test("engagement request budget reserves requests and blocks overflow", () => {
  const engagementId = `budget-test-${crypto.randomUUID()}`;
  assert.equal(reserveEngagementRequest(engagementId, 2), 1);
  assert.equal(reserveEngagementRequest(engagementId, 2), 2);
  assert.equal(getEngagementRequestCount(engagementId), 2);
  assert.throws(() => reserveEngagementRequest(engagementId, 2), /budget exhausted \(2\/2\)/);
  clearEngagementRateLimit(engagementId);
  assert.equal(getEngagementRequestCount(engagementId), 0);
});

test("cancelled engagement requests do not wait or dispatch", async () => {
  const engagementId = `rate-cancel-${crypto.randomUUID()}`;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(waitForEngagementRequest(engagementId, 1, controller.signal), /cancelled/);
  clearEngagementRateLimit(engagementId);
});
