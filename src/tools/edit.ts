import fs from "node:fs/promises";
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

export function createEditTool(cwd: string = process.cwd(), allowFallback = false): ToolDefinition {
  return {
    name: "edit_file",
    description:
      "Perform exact literal string replacement in an existing file. Must have read the file before editing. expectedHash detects stale snapshots; it is not a lock against concurrent writers.",
    parameters: {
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
    },
    execute: async (params: Record<string, any>) => {
      try {
        return await editFile(params as unknown as EditFileParams, cwd, allowFallback);
      } catch (err: unknown) {
        return `Error: ${formatError(err)}`;
      }
    },
  };
}
