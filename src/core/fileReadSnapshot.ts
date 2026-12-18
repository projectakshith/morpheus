import { createHash } from "node:crypto";
import { resolvePath } from "../utils/filesystem";
import type { ChatMessage, FileReadSnapshot } from "./types";

function hashOutput(output: string): string {
  return createHash("sha256").update(output).digest("hex");
}

export function recordFileRead(
  filePath: unknown,
  revision: unknown,
  output: string,
  cwd: string,
): FileReadSnapshot | undefined {
  if (typeof filePath !== "string" || typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return;
  if (!output.split("\n").includes(`File revision sha256: ${revision}`)) return;
  return { path: resolvePath(filePath, cwd), revision, outputHash: hashOutput(output) };
}

/** Use only actual read results that survived projection into this model request. */
export function visibleReadRevisions(messages: ChatMessage[]): Map<string, string> {
  const revisions = new Map<string, string>();
  for (const message of messages) {
    const snapshot = message.fileReadSnapshot;
    if (message.role !== "tool" || message.name !== "read_file" || message.isError ||
        !snapshot || typeof message.content !== "string") continue;
    const label = `[transcript ${message.id}]\n`;
    const output = message.content.startsWith(label) ? message.content.slice(label.length) : message.content;
    if (hashOutput(output) === snapshot.outputHash) revisions.set(snapshot.path, snapshot.revision);
  }
  return revisions;
}

export function withReadRevision(
  toolName: string,
  args: Record<string, unknown>,
  cwd: string,
  revisions: Map<string, string> | undefined,
): Record<string, unknown> {
  if (!revisions?.size) return args;
  if (toolName === "edit_files" && Array.isArray(args.edits)) {
    const edits = args.edits.map(edit => edit && typeof edit === "object" && !Array.isArray(edit)
      ? withReadRevision("edit_file", edit, cwd, revisions)
      : edit);
    return { ...args, edits };
  }
  const missingHash = args.expectedHash === undefined ||
    (typeof args.expectedHash === "string" && !args.expectedHash.trim());
  if ((toolName !== "edit_file" && toolName !== "write_file") ||
      !missingHash || typeof args.filePath !== "string" || !args.filePath) return args;
  const expectedHash = revisions.get(resolvePath(args.filePath, cwd));
  return expectedHash ? { ...args, expectedHash } : args;
}
