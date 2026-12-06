import fs from "node:fs/promises";
import { resolvePath, resolvePathWithFallbacks, exists } from "../utils/filesystem";
import type { ToolDefinition, ToolResult } from "../core/types";
import { formatError } from "../utils/errors";
import { createHash } from "node:crypto";
import { commitFileSnapshot } from "../utils/atomicFile";

export interface WriteFileParams {
  filePath: string;
  content: string;
  expectedHash?: string;
}

export async function writeFile(
  params: WriteFileParams,
  cwd: string = process.cwd(),
  allowFallback = false
): Promise<ToolResult> {
  let fullPath = resolvePath(params.filePath, cwd);
  if (allowFallback && !(await exists(fullPath))) {
    const fallback = await resolvePathWithFallbacks(params.filePath, cwd);
    if (await exists(fallback)) {
      fullPath = fallback;
    }
  }
  let previousContent: Buffer | undefined;
  try { previousContent = await fs.readFile(fullPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const beforeHash = previousContent === undefined
    ? null
    : createHash("sha256").update(previousContent).digest("hex");
  const expectedHash = params.expectedHash?.trim().toLowerCase();
  if (beforeHash && params.expectedHash === undefined) {
    throw new Error("Existing file overwrite requires expectedHash from a recent read_file result. Re-read before writing.");
  }
  if (expectedHash !== undefined && !/^[a-f0-9]{64}$/.test(expectedHash)) {
    throw new Error("expectedHash must be the full 64-character SHA-256 revision from read_file.");
  }
  if (expectedHash && (!beforeHash || beforeHash !== expectedHash)) {
    throw new Error("Stale write rejected: file does not match expectedHash. Re-read before writing.");
  }
  const committed = await commitFileSnapshot(fullPath, params.content, beforeHash);

  const lineCount = params.content.split("\n").length;
  const bytes = Buffer.byteLength(params.content, "utf-8");

  return {
    output: `Successfully wrote ${bytes} bytes (${lineCount} lines) to ${params.filePath}`,
    metadata: { changed: committed.changed, beforeHash: committed.beforeHash?.slice(0, 12), afterHash: committed.afterHash.slice(0, 12) },
  };
}

export function createWriteTool(cwd: string = process.cwd(), allowFallback = false): ToolDefinition {
  return {
    name: "write_file",
    description:
      "Create a new file or completely overwrite an existing file. Existing files require expectedHash copied from a recent read_file result. Automatically creates any missing parent directories.",
    parameters: {
      type: "object",
      properties: {
        filePath: {
          type: "string",
          description: "Path to the file to create or overwrite",
        },
        content: {
          type: "string",
          description: "Full content to write into the file",
        },
        expectedHash: {
          type: "string",
          description: "Full 64-character SHA-256 revision from read_file, required when overwriting an existing file.",
        },
      },
      required: ["filePath", "content"],
    },
    execute: async (params: Record<string, any>) => {
      try {
        return await writeFile(params as unknown as WriteFileParams, cwd, allowFallback);
      } catch (err: unknown) {
        return `Error: ${formatError(err)}`;
      }
    },
  };
}
