import { open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

const MAX_PREVIEW_BYTES = 512 * 1024;

export function markdownArtifactPaths(response: string): string[] {
  const candidates = response.matchAll(/(?:\]\(([^)\n]+\.md)\)|`([\w./-]+\.md)`|\*\*([\w./-]+\.md)\*\*|(?:^|\s)((?:[\w.-]+\/)*[\w.-]+\.md)(?=$|[\s.,;:]))/gim);
  return [...new Set(Array.from(candidates, match => match.slice(1).find(Boolean)!)
    .filter(value => !/^[a-z][a-z\d+.-]*:/i.test(value) && !value.includes("\0")))].slice(0, 8);
}

export async function readMarkdownArtifact(workspace: string, filePath: string): Promise<string> {
  const root = await realpath(workspace);
  const target = await realpath(path.resolve(root, filePath));
  const relative = path.relative(root, target);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !/\.md$/i.test(target)) {
    throw new Error("Markdown preview requires a file inside the workspace.");
  }
  const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("Markdown preview requires a regular file.");
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_PREVIEW_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8") +
      (stat.size > MAX_PREVIEW_BYTES ? "\n\n[Preview limited to 512 KiB.]" : "");
  } finally {
    await handle.close();
  }
}
