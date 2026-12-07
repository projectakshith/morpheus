import { createHash } from "node:crypto";
import type { ResearchJobStore } from "./jobStore";
import { runResearch, type ResearchRunOptions } from "./runner";

/** Run a public research job while retaining its completed collection operations. */
export async function runResearchJob(
  jobs: ResearchJobStore,
  jobId: string,
  options: Pick<ResearchRunOptions, "adapters" | "limits" | "signal" | "onProgress">,
) {
  const lease = await jobs.acquireResume(jobId);
  try {
    const job = lease.job;
    if (job.status === "complete") throw new Error("Research job already completed");
    if (job.operations.some(operation => operation.status === "intent")) {
      await lease.checkpoint({ status: "recovery-needed" });
      throw new Error("Research job has an unsettled operation that requires recovery");
    }
    await lease.checkpoint({ status: "running" });
    let readIndex = 0;
    const attempt = job.revision;

    async function readOnce<T>(kind: "search" | "read", key: string, input: unknown, execute: () => Promise<T>): Promise<T> {
      const inputHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
      const baseId = `${kind}_${key}_${inputHash}`;
      const saved = lease.job.operations.find(operation =>
        operation.id.startsWith(baseId) && operation.status === "completed",
      );
      const id = saved?.id ?? `${baseId}_${attempt}`;
      await lease.beginOperation({ id, kind, replayPolicy: "read-only", inputHash });
      if (saved) return lease.replayResult(id) as T;
      let result: T;
      try {
        result = await execute();
      } catch (error) {
        await lease.failOperation(id, error instanceof Error && error.message ? error.message.slice(0, 1_000) : "Adapter failed");
        throw error;
      }
      await lease.completeOperation(id, result);
      return result;
    }

    const result = await runResearch({
      runId: jobId,
      question: job.goal,
      limits: options.limits,
      signal: options.signal,
      onProgress: options.onProgress,
      adapters: {
        search: (query, maxResults, signal) => readOnce(
          "search", "results", [query, maxResults], () => options.adapters.search(query, maxResults, signal),
        ),
        read: (source, maxBytes, signal) => readOnce(
          "read", String(readIndex++), [source.url, maxBytes], () => options.adapters.read(source, maxBytes, signal),
        ),
        synthesize: options.adapters.synthesize,
      },
    });
    const unsettled = lease.job.operations.some(operation => operation.status === "intent");
    if (!unsettled) {
      const reportId = `report_${attempt}`;
      const inputHash = createHash("sha256").update(JSON.stringify(result.report)).digest("hex");
      await lease.beginOperation({ id: reportId, kind: "validate", replayPolicy: "never", inputHash });
      try {
        await lease.completeOperation(reportId, result.report);
      } catch (error) {
        await lease.checkpoint({ status: "recovery-needed" });
        throw error;
      }
    }
    await lease.checkpoint({
      status: unsettled ? "recovery-needed" : result.report.stopReason === "cancelled" ? "cancelled" : result.status,
      acceptance: "pending",
    });
    return result;
  } finally {
    await lease.release();
  }
}
