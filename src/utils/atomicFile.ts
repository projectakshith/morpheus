import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";

const localQueues = new Map<string, Promise<void>>();

function hash(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

async function acquireLock(lockPath: string): Promise<() => Promise<void>> {
  const started = Date.now();
  while (true) {
    try {
      const handle = await fs.open(lockPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, host: os.hostname(), createdAt: Date.now() }));
      await handle.close();
      return async () => { await fs.unlink(lockPath).catch(() => undefined); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const owner = JSON.parse(await fs.readFile(lockPath, "utf8")) as { pid?: number; host?: string };
        if (owner.host === os.hostname() && Number.isInteger(owner.pid) && owner.pid! > 0) {
          try { process.kill(owner.pid!, 0); }
          catch (probeError) {
            if ((probeError as NodeJS.ErrnoException).code === "ESRCH") {
              await fs.unlink(lockPath).catch(() => undefined);
              continue;
            }
          }
        }
      } catch {
        // Another writer may still be creating the lock record. Retry without removing it.
      }
      if (Date.now() - started > 30_000) throw new Error(`Timed out waiting for file lock: ${lockPath}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

/** Commit only if the file still matches the snapshot read by the caller. */
export async function commitFileSnapshot(
  filePath: string,
  content: string,
  expectedHash: string | null
): Promise<{ beforeHash: string | null; afterHash: string; changed: boolean }> {
  const target = path.resolve(filePath);
  const previous = localQueues.get(target) ?? Promise.resolve();
  let releaseQueue!: () => void;
  const queued = new Promise<void>((resolve) => { releaseQueue = resolve; });
  const chained = previous.then(() => queued);
  localQueues.set(target, chained);
  await previous;
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const releaseLock = await acquireLock(`${target}.morpheus-lock`);
    try {
      let current: Buffer | null;
      let mode: number | undefined;
      try {
        if ((await fs.lstat(target)).isSymbolicLink()) throw new Error("Refusing to replace a symbolic link.");
        const stat = await fs.stat(target);
        mode = stat.mode & 0o777;
        current = await fs.readFile(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        current = null;
      }
      const beforeHash = current === null ? null : hash(current);
      if (beforeHash !== expectedHash) throw new Error("File changed since it was read; re-read and retry the edit.");
      if (current?.equals(Buffer.from(content, "utf8"))) {
        return { beforeHash, afterHash: beforeHash!, changed: false };
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tempPath = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(tempPath, content, { encoding: "utf8", mode: mode ?? 0o666 });
        if (mode !== undefined) await fs.chmod(tempPath, mode);
        await fs.rename(tempPath, target);
      } catch (error) {
        await fs.unlink(tempPath).catch(() => undefined);
        throw error;
      }
      return { beforeHash, afterHash: hash(content), changed: true };
    } finally {
      await releaseLock();
    }
  } finally {
    releaseQueue();
    if (localQueues.get(target) === chained) localQueues.delete(target);
  }
}
