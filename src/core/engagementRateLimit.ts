const nextDispatchAt = new Map<string, number>();

export interface RateLimitClock {
  now?: () => number;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

function cancellableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Request cancelled while rate limited."));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new Error("Request cancelled while rate limited."));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Reserve one dispatch slot shared by every target request in an engagement. */
export async function waitForEngagementRequest(
  engagementId: string,
  requestsPerSecond: number,
  signal?: AbortSignal,
  clock: RateLimitClock = {}
): Promise<void> {
  if (signal?.aborted) throw new Error("Request cancelled while rate limited.");
  const now = clock.now ?? Date.now;
  const interval = 1000 / Math.max(1, Math.floor(requestsPerSecond));
  const current = now();
  const dispatchAt = Math.max(current, nextDispatchAt.get(engagementId) ?? current);
  nextDispatchAt.set(engagementId, dispatchAt + interval);
  const delay = Math.max(0, dispatchAt - current);
  if (delay > 0) await (clock.sleep ?? cancellableSleep)(delay, signal);
  if (signal?.aborted) throw new Error("Request cancelled while rate limited.");
}

export function clearEngagementRateLimit(engagementId: string): void {
  nextDispatchAt.delete(engagementId);
}
