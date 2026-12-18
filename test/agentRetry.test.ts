import test from "node:test";
import assert from "node:assert/strict";
import { consumeStreamWithAutoRetry, isRetryableStreamError, nextAutoRetryDelayMs } from "../src/core/agent";
import type { StreamEvent } from "../src/provider/operator";

test("agent retries transient stream failures but not aborts or client errors", () => {
  assert.equal(isRetryableStreamError(new Error("[Operator] Stream ended before a terminal finish reason or [DONE] marker")), true);
  assert.equal(isRetryableStreamError(new Error("[Operator HTTP 503] upstream overloaded")), true);
  assert.equal(isRetryableStreamError(new Error("[Operator HTTP 404] model not found")), false);
  assert.equal(isRetryableStreamError(new Error("[Operator HTTP 400] bad request")), false);
  assert.equal(isRetryableStreamError(new Error("[Upstream Error] parallel_tool_calls is not supported")), false);
  const abort = new Error("Aborted");
  abort.name = "AbortError";
  assert.equal(isRetryableStreamError(abort), false);
});

test("permanent upstream SSE failures are not replayed", () => {
  assert.equal(isRetryableStreamError(new Error("[Upstream Error] model not found")), false);
  assert.equal(isRetryableStreamError(new Error("[Upstream Error] invalid api key")), false);
  assert.equal(isRetryableStreamError(new Error("[Upstream Error] upstream overloaded")), true);
  assert.equal(isRetryableStreamError(new Error("[Upstream Error] rate limit exceeded")), true);
});

test("agent retry delays back off from fast retries into long cooldowns", () => {
  assert.equal(nextAutoRetryDelayMs(0), 1_000);
  assert.equal(nextAutoRetryDelayMs(1), 2_000);
  assert.equal(nextAutoRetryDelayMs(2), 4_000);
  assert.equal(nextAutoRetryDelayMs(3), 30_000);
  assert.equal(nextAutoRetryDelayMs(4), 60_000);
});

test("consumeStreamWithAutoRetry replays a truncated stream and clears the retry banner once", async () => {
  let calls = 0;
  const retries: Array<{ attempt: number; delayMs: number } | null> = [];
  const text: string[] = [];

  await consumeStreamWithAutoRetry(
    () => {
      calls++;
      if (calls === 1) {
        return (async function* () {
          throw new Error("[Operator] Stream ended unexpectedly");
        })();
      }
      return (async function* () {
        yield { type: "text", text: "hi" } satisfies StreamEvent;
        yield { type: "text", text: "!" } satisfies StreamEvent;
        yield { type: "text", text: "?" } satisfies StreamEvent;
      })();
    },
    (event) => {
      if (event.type === "text" && event.text) text.push(event.text);
    },
    {
      onRetry: (info) => retries.push(info ? { attempt: info.attempt, delayMs: info.delayMs } : null),
      sleep: async () => {},
    }
  );

  assert.deepEqual(text, ["hi", "!", "?"]);
  assert.deepEqual(retries, [{ attempt: 1, delayMs: 1_000 }, null]);
});

test("consumeStreamWithAutoRetry stops replaying after the retry cap", async () => {
  const retries: Array<{ attempt: number } | null> = [];
  let calls = 0;

  await assert.rejects(
    consumeStreamWithAutoRetry(
      () => {
        calls++;
        return (async function* () {
          throw new Error("[Operator] Stream ended unexpectedly");
        })();
      },
      () => {},
      {
        onRetry: (info) => retries.push(info ? { attempt: info.attempt } : null),
        sleep: async () => {},
      }
    ),
    /Stream ended unexpectedly/
  );

  assert.ok(calls > 1 && calls <= 12, `expected a bounded number of attempts, saw ${calls}`);
  assert.equal(retries.at(-1), null);
  assert.equal(retries.filter(Boolean).length, calls - 1);
});

test("consumeStreamWithAutoRetry clears the retry banner when aborted during cooldown", async () => {
  const retries: Array<{ attempt: number } | null> = [];

  await assert.rejects(
    consumeStreamWithAutoRetry(
      () => (async function* () {
        throw new Error("socket hang up");
      })(),
      () => {},
      {
        onRetry: (info) => retries.push(info ? { attempt: info.attempt } : null),
        sleep: async () => {
          const abort = new Error("Aborted");
          abort.name = "AbortError";
          throw abort;
        },
      }
    ),
    (error: Error) => error.name === "AbortError"
  );

  assert.deepEqual(retries, [{ attempt: 1 }, null]);
});
