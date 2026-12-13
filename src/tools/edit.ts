import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createPatch } from "diff";
import { resolvePath, resolvePathWithFallbacks, exists, detectLineEnding, normalizeLineEndings } from "../utils/filesystem";
import type { ToolDefinition, ToolResult } from "../core/types";
import { formatError } from "../utils/errors";
import { commitFileSnapshot } from "../utils/atomicFile";

export interface EditFileParams {
  filePath: string;
  oldString: string;
  newString: string;
  replaceAll?: boolean;
  expectedHash?: string;
}

export async function editFile(
  params: EditFileParams,
  cwd: string = process.cwd(),
  allowFallback = false
): Promise<ToolResult> {
  const fullPath = allowFallback
    ? await resolvePathWithFallbacks(params.filePath, cwd)
    : resolvePath(params.filePath, cwd);

  if (!(await exists(fullPath))) {
    throw new Error(`File not found: ${params.filePath}`);
  }

  if (params.oldString === params.newString) {
    throw new Error("oldString and newString are identical. No edits to apply.");
  }

  const rawBytes = await fs.readFile(fullPath);
  const raw = rawBytes.toString("utf-8");
  const beforeHash = createHash("sha256").update(rawBytes).digest("hex");

  const expectedHash = params.expectedHash?.trim().toLowerCase();
  if (!expectedHash) {
    throw new Error("Editing an existing file requires expectedHash from a recent read_file result. Re-read before editing.");
  }
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error("expectedHash must be the full 64-character SHA-256 revision from read_file.");
  }
  if (beforeHash !== expectedHash) {
    throw new Error(
      `Stale edit rejected: ${params.filePath} has changed on disk (expected ${expectedHash}, current ${beforeHash}). Re-read before editing.`
    );
  }

  const ending = detectLineEnding(raw);
  const normalized = normalizeLineEndings(raw);
  const normalizedOld = normalizeLineEndings(params.oldString);
  const normalizedNew = normalizeLineEndings(params.newString);

  if (!normalizedOld) throw new Error("oldString must not be empty.");

  let updatedContent: string;

  if (normalized.includes(normalizedOld)) {
    const occurrences = normalized.split(normalizedOld).length - 1;

    if (occurrences > 1 && !params.replaceAll) {
      throw new Error(
        `Found ${occurrences} matches for oldString in ${params.filePath}. Provide more surrounding context to ensure uniqueness, or pass replaceAll: true.`
      );
    }

    const replaceLiteral = () => normalizedNew;
    updatedContent = params.replaceAll
      ? normalized.replaceAll(normalizedOld, replaceLiteral)
      : normalized.replace(normalizedOld, replaceLiteral);
  } else {
    throw new Error(
      `oldString not found in ${params.filePath}. Ensure you have read the file recently and preserved exact indentation.`
    );
  }

  const finalContent = ending === "\r\n"
    ? updatedContent.replaceAll("\n", "\r\n")
    : updatedContent;

  const committed = await commitFileSnapshot(fullPath, finalContent, beforeHash);
  const afterHash = committed.afterHash;

  /* Generate clean unified diff */
  const patch = createPatch(params.filePath, raw, finalContent, "", "", { context: 3 });
  const patchLines = patch.split("\n").slice(4).join("\n").trim();

  return {
    output: `Successfully applied edits to ${params.filePath} [${beforeHash.slice(0, 8)} -> ${afterHash.slice(0, 8)}].\n\n${patchLines}`,
    metadata: {
      changed: committed.changed,
      beforeHash: beforeHash.slice(0, 12),
      afterHash: afterHash.slice(0, 12),
    },
  };
}

const editParameters: ToolDefinition["parameters"] = {
  type: "object",
  properties: {
    filePath: {
      type: "string",
      description: "Path to the file to edit",
    },
    oldString: {
      type: "string",
      description: "The exact text to replace",
    },
    newString: {
      type: "string",
      description: "The new text to replace it with",
    },
    replaceAll: {
      type: "boolean",
      description: "Replace all occurrences (defaults to false)",
    },
    expectedHash: {
      type: "string",
      description: "Full 64-character SHA-256 revision from read_file. Rejects if file changed on disk.",
    },
  },
  required: ["filePath", "oldString", "newString"],
};

export function createEditTool(cwd: string = process.cwd(), allowFallback = false): ToolDefinition {
  return {
    name: "edit_file",
    description:
      "Perform exact literal string replacement in an existing file. Must have read the file before editing. expectedHash detects stale snapshots; it is not a lock against concurrent writers.",
    parameters: editParameters,
    execute: async (params: Record<string, any>) => {
      try {
        return await editFile(params as unknown as EditFileParams, cwd, allowFallback);
      } catch (err: unknown) {
        return `Error: ${formatError(err)}`;
      }
    },
  };
}

export interface BatchEditDiff {
  filePath: string;
  output: string;
}

const BATCH_EDIT_CONCURRENCY = 4;

async function settleBatch<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(BATCH_EDIT_CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: "fulfilled", value: await run(items[index]) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }));
  return results;
}

export function createBatchEditTool(): ToolDefinition {
  return {
    name: "edit_files",
    description: "Apply independent replacements to two or more distinct existing files in one call. Read every target first. After checking all workspace targets, Morpheus runs up to four writes at a time against their individual revisions and reports each outcome.",
    parameters: {
      type: "object",
      properties: {
        edits: {
          type: "array",
          minItems: 2,
          items: {
            ...editParameters,
            additionalProperties: false,
            properties: {
              ...editParameters.properties,
              expectedHash: {
                type: "string",
                description: "Optional. Defaults to the visible read_file revision for this file. A stale revision is rejected.",
              },
            },
          },
        },
      },
      required: ["edits"],
      additionalProperties: false,
    },
    execute: async ({ edits }, cwd = process.cwd(), signal) => {
      const root = await fs.realpath(cwd);
      const prepared = await settleBatch(edits as EditFileParams[], async params => {
        signal?.throwIfAborted();
        const requested = resolvePath(params.filePath, cwd);
        const requestedRelative = path.relative(cwd, requested);
        if (requestedRelative === ".." || requestedRelative.startsWith(`..${path.sep}`) || path.isAbsolute(requestedRelative)) {
          throw new Error(`Batch target is outside the workspace: ${params.filePath}`);
        }
        const target = await fs.realpath(requested).catch(() => null);
        const relative = target && path.relative(root, target);
        const entry = target && await fs.lstat(requested, { bigint: true }).catch(() => null);
        if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relative) || !entry || !entry.isFile()) {
          throw new Error(`Batch target must be an existing regular file inside the workspace: ${params.filePath}`);
        }
        return { params, relative, identity: `${entry.dev}:${entry.ino}` };
      });
      if (signal?.aborted) {
        return { output: "[Tool cancelled before execution.]", status: "cancelled", metadata: { effect: "none" } };
      }
      const targets = prepared.map(result => {
        if (result.status === "rejected") throw result.reason;
        return result.value;
      });
      if (new Set(targets.map(target => target.identity)).size !== targets.length) {
        return "Error: A batch must target each file only once.";
      }

      const results = await settleBatch(targets, ({ params, relative }) =>
        signal?.aborted ? Promise.resolve(undefined) : editFile({ ...params, filePath: relative }, root),
      );
      const summaries: string[] = [];
      const diffs: BatchEditDiff[] = [];
      const fullDiffs: string[] = [];
      let completed = 0;
      let skipped = 0;
      results.forEach((result, index) => {
        const { filePath } = targets[index].params;
        const label = JSON.stringify(filePath);
        if (result.status === "rejected") {
          summaries.push(`Failed ${label}: ${formatError(result.reason).replace(/[\r\n]+/g, " ")}`);
          return;
        }
        if (!result.value) {
          skipped++;
          summaries.push(`Skipped ${label}: batch cancelled before this edit started.`);
          return;
        }
        completed++;
        const { output, metadata } = result.value;
        if (metadata?.changed === false) {
          summaries.push(`Unchanged ${label}.`);
          return;
        }
        summaries.push(`Applied ${label} [${metadata?.beforeHash} -> ${metadata?.afterHash}].`);
        fullDiffs.push(output);
        diffs.push({ filePath, output: Buffer.from(output).subarray(0, 24 * 1024).toString("utf8") });
      });
      const failed = results.length - completed - skipped;
      const skippedCount = skipped ? `, ${skipped} skipped` : "";
      const receipt = [`Batch edits: ${diffs.length} applied, ${failed} failed, ${completed - diffs.length} unchanged${skippedCount}.`, ...summaries].join("\n");
      return {
        output: [receipt, ...fullDiffs].join("\n\n"),
        status: skipped === targets.length ? "cancelled" : !completed ? "error" : failed || skipped ? "partial" : "success",
        metadata: { changed: diffs.length > 0, batchEditDiffs: diffs, ...(skipped === targets.length ? { effect: "none" } : {}) },
      };
    },
  };
}
