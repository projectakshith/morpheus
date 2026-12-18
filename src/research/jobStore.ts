import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export type ResearchJobStatus = "queued" | "running" | "partial" | "complete" | "cancelled" | "recovery-needed";
export type ResearchOperationKind = "search" | "read" | "synthesize" | "validate";
export type ResearchReplayPolicy = "read-only" | "never";

export interface ResearchJobOperation {
  readonly id: string;
  readonly kind: ResearchOperationKind;
  readonly replayPolicy: ResearchReplayPolicy;
  readonly inputHash: string;
  readonly status: "intent" | "completed" | "failed";
  readonly result?: unknown;
  readonly error?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
}

/** Versioned durable record for a standalone, public-read research job. */
export interface ResearchJobRecord {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly goal: string;
  readonly workspaceId: string;
  readonly capabilityProfile: "public-read";
  readonly status: ResearchJobStatus;
  readonly revision: number;
  readonly operationCursor: number;
  readonly acceptance: "pending" | "accepted" | "rejected";
  readonly usage: Readonly<{ inputTokens: number; outputTokens: number }>;
  readonly operations: readonly ResearchJobOperation[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateResearchJobInput {
  id?: string;
  goal: string;
  workspaceId: string;
  status?: ResearchJobStatus;
}

export interface ResearchJobStoreOptions {
  lockWaitMs?: number;
  staleLockMs?: number;
}

const DEFAULT_LOCK_WAIT_MS = 0;
const DEFAULT_STALE_LOCK_MS = 60_000;
const MAX_RESULT_BYTES = 1_000_000;
const OPERATION_KINDS = new Set<ResearchOperationKind>(["search", "read", "synthesize", "validate"]);
const STATUSES = new Set<ResearchJobStatus>(["queued", "running", "partial", "complete", "cancelled", "recovery-needed"]);

/** Durable checkpoint store. A lease is required for every update/resume. */
export class ResearchJobStore {
  readonly directory: string;
  private readonly lockWaitMs: number;
  private readonly staleLockMs: number;

  constructor(directory: string, options: ResearchJobStoreOptions = {}) {
    if (!directory) throw new TypeError("directory must be a non-empty path");
    this.directory = path.resolve(directory);
    this.lockWaitMs = options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
    this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
    if (!Number.isSafeInteger(this.lockWaitMs) || this.lockWaitMs < 0) throw new RangeError("lockWaitMs must be a non-negative safe integer");
    if (!Number.isSafeInteger(this.staleLockMs) || this.staleLockMs <= 0) throw new RangeError("staleLockMs must be a positive safe integer");
  }

  async create(input: CreateResearchJobInput): Promise<ResearchJobRecord> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const record: ResearchJobRecord = Object.freeze({
      schemaVersion: 1,
      id: safeId(input.id ?? `job_${randomUUID()}`),
      goal: boundedText(input.goal, "goal", 4_096),
      workspaceId: boundedText(input.workspaceId, "workspaceId", 512),
      capabilityProfile: "public-read",
      status: status(input.status ?? "queued"),
      revision: 1,
      operationCursor: 0,
      acceptance: "pending",
      usage: Object.freeze({ inputTokens: 0, outputTokens: 0 }),
      operations: Object.freeze([]),
      createdAt: now,
      updatedAt: now,
    });
    const destination = this.jobPath(record.id);
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await linkNoReplace(temporary, destination);
      return cloneRecord(record);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async load(id: string): Promise<ResearchJobRecord> {
    return parseRecord(await readFile(this.jobPath(id), "utf8"), id);
  }

  /** Acquire exclusive ownership before resuming a job. A live owner's lock is never stolen. */
  async acquireResume(id: string): Promise<ResearchJobLease> {
    const jobId = safeId(id);
    const filePath = this.jobPath(jobId);
    const lockPath = `${filePath}.lock`;
    await this.load(jobId); // Verify that this job exists before creating a lease.
    const startedWaitingAt = Date.now();
    const token = randomUUID();
    while (true) {
      let handle: Awaited<ReturnType<typeof open>> | undefined;
      try {
        handle = await open(lockPath, "wx", 0o600);
        const lock: LockRecord = { pid: process.pid, host: hostname(), token, createdAt: Date.now() };
        await handle.writeFile(JSON.stringify(lock), "utf8");
        await handle.sync();
        await handle.close();
        break;
      } catch (error) {
        if (handle) {
          await handle.close().catch(() => undefined);
          await unlink(lockPath).catch(() => undefined);
          throw error;
        }
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = await this.inspectLock(lockPath);
        if (existing === "missing") continue;
        if (existing === "stale") throw new Error(`research job has a stale resume lock requiring explicit recovery: ${jobId}`);
        if (Date.now() - startedWaitingAt >= this.lockWaitMs) throw new Error(`research job is already being resumed: ${jobId}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    try {
      return new ResearchJobLease(this, await this.load(jobId), lockPath, token);
    } catch (error) {
      await this.releaseLock(lockPath, token);
      throw error;
    }
  }

  async saveLease(job: ResearchJobRecord, lockPath: string, token: string): Promise<ResearchJobRecord> {
    if (lockPath !== `${this.jobPath(job.id)}.lock`) throw new Error("research job lease does not match the checkpoint");
    const lock = parseLock(await readFile(lockPath, "utf8"));
    if (lock.token !== token) throw new Error("research job lease is no longer the active owner");
    const current = await this.load(job.id);
    if (current.revision !== job.revision) throw new Error("research job checkpoint revision changed unexpectedly");
    const next = validateRecord({ ...job, revision: job.revision + 1, updatedAt: Date.now() }, job.id);
    const destination = this.jobPath(job.id);
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await rename(temporary, destination);
      return cloneRecord(next);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  async releaseLock(lockPath: string, token: string): Promise<void> {
    try {
      const lock = parseLock(await readFile(lockPath, "utf8"));
      if (lock.token === token) await unlink(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  private jobPath(id: string): string { return path.join(this.directory, `${safeId(id)}.json`); }

  private async inspectLock(lockPath: string): Promise<"missing" | "held" | "stale"> {
    let raw: string;
    let lockStat: Awaited<ReturnType<typeof stat>>;
    try { [raw, lockStat] = await Promise.all([readFile(lockPath, "utf8"), stat(lockPath)]); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing"; throw error; }
    let lock: LockRecord;
    try { lock = parseLock(raw); } catch {
      // Do not remove a partially written live lock. Give its owner time to finish.
      return Date.now() - lockStat.mtimeMs > this.staleLockMs ? "stale" : "held";
    }
    if (Date.now() - lock.createdAt <= this.staleLockMs) return "held";
    if (lock.host !== hostname() || processIsAlive(lock.pid)) return "held";
    return "stale";
  }
}

export class ResearchJobLease {
  private active = true;
  private current: ResearchJobRecord;
  private pendingUpdate?: Promise<ResearchJobRecord>;

  constructor(private readonly store: ResearchJobStore, job: ResearchJobRecord, private readonly lockPath: string, private readonly token: string) {
    this.current = cloneRecord(job);
  }

  get job(): ResearchJobRecord { this.assertActive(); return cloneRecord(this.current); }

  async checkpoint(patch: Partial<Pick<ResearchJobRecord, "status" | "acceptance" | "usage" | "operationCursor">>): Promise<ResearchJobRecord> {
    this.assertActive();
    const next = validateRecord({ ...this.current, ...patch }, this.current.id);
    return this.commit(next);
  }

  async beginOperation(input: { id: string; kind: ResearchOperationKind; replayPolicy: ResearchReplayPolicy; inputHash: string }): Promise<ResearchJobRecord> {
    this.assertActive();
    const id = boundedText(input.id, "operation id", 256);
    if (!OPERATION_KINDS.has(input.kind)) throw new TypeError("unsupported research operation kind");
    if (input.replayPolicy !== "read-only" && input.replayPolicy !== "never") throw new TypeError("invalid replay policy");
    if (!/^[a-f0-9]{64}$/i.test(input.inputHash)) throw new TypeError("inputHash must be a SHA-256 hex digest");
    const existing = this.current.operations.find((operation) => operation.id === id);
    if (existing) {
      if (existing.kind !== input.kind || existing.replayPolicy !== input.replayPolicy || existing.inputHash !== input.inputHash) {
        throw new Error("operation ID already exists with different inputs");
      }
      if (existing.status === "completed" && existing.replayPolicy === "read-only") return this.job;
      throw new Error(`operation ${id} is already recorded and is not safe to execute again`);
    }
    const operation: ResearchJobOperation = Object.freeze({
      id, kind: input.kind, replayPolicy: input.replayPolicy, inputHash: input.inputHash,
      status: "intent", startedAt: Date.now(),
    });
    return this.commit(validateRecord({
      ...this.current,
      operationCursor: this.current.operationCursor + 1,
      operations: [...this.current.operations, operation],
    }, this.current.id));
  }

  async completeOperation(id: string, result: unknown): Promise<ResearchJobRecord> {
    return this.finishOperation(id, "completed", result);
  }

  async failOperation(id: string, error: string): Promise<ResearchJobRecord> {
    return this.finishOperation(id, "failed", undefined, boundedText(error, "error", 1_000));
  }

  /** Only completed read-only results can be replayed; intent/failed operations must be reconciled. */
  replayResult(id: string): unknown | undefined {
    this.assertActive();
    const operation = this.current.operations.find((item) => item.id === id);
    if (!operation || operation.status !== "completed" || operation.replayPolicy !== "read-only") return undefined;
    return cloneJson(operation.result);
  }

  async release(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    await this.pendingUpdate?.catch(() => undefined);
    await this.store.releaseLock(this.lockPath, this.token);
  }

  private async finishOperation(id: string, status: "completed" | "failed", result?: unknown, error?: string): Promise<ResearchJobRecord> {
    this.assertActive();
    const index = this.current.operations.findIndex((item) => item.id === id);
    if (index < 0) throw new Error(`unknown operation: ${id}`);
    const previous = this.current.operations[index];
    if (previous.status !== "intent") throw new Error(`operation already settled: ${id}`);
    let storedResult: unknown;
    if (status === "completed") {
      storedResult = cloneJson(result);
      if (Buffer.byteLength(JSON.stringify(storedResult), "utf8") > MAX_RESULT_BYTES) throw new RangeError("operation result exceeds checkpoint limit");
    }
    const operation: ResearchJobOperation = Object.freeze({ ...previous, status, ...(status === "completed" ? { result: storedResult } : { error }), finishedAt: Date.now() });
    const operations = [...this.current.operations];
    operations[index] = operation;
    return this.commit(validateRecord({ ...this.current, operations }, this.current.id));
  }

  private async commit(next: ResearchJobRecord): Promise<ResearchJobRecord> {
    if (this.pendingUpdate) throw new Error("research job checkpoint update is already in progress");
    this.pendingUpdate = this.store.saveLease(next, this.lockPath, this.token);
    try {
      this.current = await this.pendingUpdate;
      return cloneRecord(this.current);
    } finally {
      this.pendingUpdate = undefined;
    }
  }

  private assertActive(): void { if (!this.active) throw new Error("research job lease has been released"); }
}

interface LockRecord { pid: number; host: string; token: string; createdAt: number }

function safeId(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new TypeError("job ID must contain only letters, digits, underscore or hyphen");
  return value;
}
function boundedText(value: unknown, name: string, limit: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit) throw new TypeError(`${name} must be non-empty and at most ${limit} characters`);
  return value;
}
function status(value: unknown): ResearchJobStatus {
  if (typeof value !== "string" || !STATUSES.has(value as ResearchJobStatus)) throw new TypeError("invalid research job status");
  return value as ResearchJobStatus;
}
function cloneJson<T>(value: T): T {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new TypeError("value must be JSON serializable");
  return JSON.parse(encoded) as T;
}
function cloneRecord(value: ResearchJobRecord): ResearchJobRecord { return deepFreeze(cloneJson(value)); }
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}
function validateRecord(value: unknown, expectedId?: string): ResearchJobRecord {
  if (!value || typeof value !== "object") throw new TypeError("invalid research job record");
  const record = value as ResearchJobRecord;
  if (record.schemaVersion !== 1 || safeId(record.id) !== expectedId && expectedId !== undefined) throw new TypeError("invalid research job identity or schema");
  safeId(record.id);
  boundedText(record.goal, "goal", 4_096);
  boundedText(record.workspaceId, "workspaceId", 512);
  if (record.capabilityProfile !== "public-read") throw new TypeError("unsupported research capability profile");
  status(record.status);
  if (!Number.isSafeInteger(record.revision) || record.revision < 1 || !Number.isSafeInteger(record.operationCursor) || record.operationCursor < 0) throw new TypeError("invalid research job revision or operation cursor");
  if (!record.usage || !Number.isSafeInteger(record.usage.inputTokens) || record.usage.inputTokens < 0 || !Number.isSafeInteger(record.usage.outputTokens) || record.usage.outputTokens < 0) throw new TypeError("invalid research usage");
  if (!(record.acceptance === "pending" || record.acceptance === "accepted" || record.acceptance === "rejected")) throw new TypeError("invalid research acceptance state");
  if (!Array.isArray(record.operations) || record.operations.length > 10_000) throw new TypeError("invalid research operations");
  const ids = new Set<string>();
  for (const item of record.operations) {
    if (!item || typeof item !== "object" || ids.has(item.id) || !item.id || !OPERATION_KINDS.has(item.kind) || !(item.replayPolicy === "read-only" || item.replayPolicy === "never") || !/^[a-f0-9]{64}$/i.test(item.inputHash)) throw new TypeError("invalid research operation");
    ids.add(item.id);
    if (!(item.status === "intent" || item.status === "completed" || item.status === "failed") || !Number.isFinite(item.startedAt)) throw new TypeError("invalid research operation state");
    if (item.status === "completed" && item.replayPolicy === "read-only" && Buffer.byteLength(JSON.stringify(item.result), "utf8") > MAX_RESULT_BYTES) throw new TypeError("research operation result exceeds checkpoint limit");
  }
  if (!Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) throw new TypeError("invalid research timestamps");
  return deepFreeze(cloneJson(record));
}
function parseRecord(raw: string, expectedId: string): ResearchJobRecord {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new TypeError("research job checkpoint is not valid JSON"); }
  return validateRecord(value, safeId(expectedId));
}
function parseLock(raw: string): LockRecord {
  const value = JSON.parse(raw) as Partial<LockRecord>;
  if (!Number.isSafeInteger(value.pid) || (value.pid ?? 0) <= 0 || typeof value.host !== "string" || typeof value.token !== "string" || !Number.isFinite(value.createdAt)) throw new TypeError("invalid research job lock");
  return value as LockRecord;
}
function processIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
async function linkNoReplace(source: string, destination: string): Promise<void> {
  // A hard link provides atomic create-if-absent semantics on the same filesystem.
  const fs = await import("node:fs/promises");
  await fs.link(source, destination);
}
