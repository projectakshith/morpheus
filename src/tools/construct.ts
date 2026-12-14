import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

export const CONSTRUCT_DIR = path.join(os.homedir(), ".morpheus", "construct");
export const MAX_LINES = 2000;
export const MAX_BYTES = 32 * 1024;

const TOOL_OUTPUT_LIMITS: Record<string, { maxLines: number; maxBytes: number }> = {
  bash: { maxLines: 1200, maxBytes: 24 * 1024 },
  grep_code: { maxLines: 800, maxBytes: 16 * 1024 },
  list_dir: { maxLines: 240, maxBytes: 10 * 1024 },
  http_request: { maxLines: 1200, maxBytes: 24 * 1024 },
  http_probe: { maxLines: 1200, maxBytes: 24 * 1024 },
  read_file: { maxLines: 800, maxBytes: 16 * 1024 },
  uplink_search: { maxLines: 600, maxBytes: 16 * 1024 },
  uplink_browse: { maxLines: 1000, maxBytes: 24 * 1024 },
};

export interface TruncationResult {
  content: string;
  truncated: boolean;
  outputPath?: string;
}

/**
 * Ensures tool output does not exceed token bounds.
 * If exceeded, writes the full output to The Construct (~/.morpheus/construct/)
 * and returns a preview with a pointer to the full file.
 */
export async function truncateOutput(
  text: string,
  options: { maxLines?: number; maxBytes?: number; toolName?: string } = {}
): Promise<TruncationResult> {
  const toolLimit = options.toolName ? TOOL_OUTPUT_LIMITS[options.toolName] : undefined;
  const maxLines = options.maxLines ?? toolLimit?.maxLines ?? MAX_LINES;
  const maxBytes = options.maxBytes ?? toolLimit?.maxBytes ?? MAX_BYTES;

  const lines = text.split("\n");
  const totalBytes = Buffer.byteLength(text, "utf-8");

  if (lines.length <= maxLines && totalBytes <= maxBytes) {
    return { content: text, truncated: false };
  }

  const headBudget = Math.floor(maxBytes * 0.4);
  const tailBudget = maxBytes - headBudget;
  const headLines: string[] = [];
  const tailLines: string[] = [];
  let headBytes = 0;
  let tailBytes = 0;
  let headEnd = -1;
  let tailStart = lines.length;

  for (let i = 0; i < lines.length && headLines.length < Math.ceil(maxLines * 0.4); i++) {
    const lineBytes = Buffer.byteLength(lines[i], "utf-8") + 1;
    if (headBytes + lineBytes > headBudget) break;
    headLines.push(lines[i]);
    headBytes += lineBytes;
    headEnd = i;
  }

  for (
    let i = lines.length - 1;
    i > headEnd && headLines.length + tailLines.length < maxLines;
    i--
  ) {
    const lineBytes = Buffer.byteLength(lines[i], "utf-8") + 1;
    if (tailBytes + lineBytes > tailBudget) break;
    tailLines.unshift(lines[i]);
    tailBytes += lineBytes;
    tailStart = i;
  }

  const omittedLines = Math.max(0, tailStart - headEnd - 1);
  const omittedBytes = Math.max(0, totalBytes - headBytes - tailBytes);
  const marker = `... [${omittedLines} lines, ${omittedBytes} bytes omitted; the model has not seen this content] ...`;
  const previewLines = [...headLines, marker, ...tailLines];

  await fs.mkdir(CONSTRUCT_DIR, { recursive: true });
  const filename = `tool_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.log`;
  const fullPath = path.join(CONSTRUCT_DIR, filename);
  await fs.writeFile(fullPath, text, { encoding: "utf-8", mode: 0o600 });

  const preview = previewLines.join("\n");
  const hint = `Captured output saved to: ${fullPath}\nThe omitted content was not shown to the model. Use grep or read_file with offset/limit to inspect it.`;

  return {
    content: `${preview}\n\n... [TRUNCATED] ...\n\n${hint}`,
    truncated: true,
    outputPath: fullPath,
  };
}
