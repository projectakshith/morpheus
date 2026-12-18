import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePath, exists } from "../utils/filesystem";
import type { ToolDefinition, ToolResult } from "../core/types";
import { formatError } from "../utils/errors";

export interface GrepParams {
  pattern: string;
  searchPath?: string;
  caseSensitive?: boolean;
  maxMatches?: number;
  includeDocs?: boolean;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".next",
  "build",
  "coverage",
  ".DS_Store",
  "target",
  "venv",
  ".venv",
]);

const IGNORED_FILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "Cargo.lock",
  "go.sum",
  ".DS_Store",
  "LICENSE",
  "LICENSE.txt",
  "LICENSE.md",
  "LICENCE",
  "CODE_OF_CONDUCT.md",
]);

const ASSET_OR_BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".svg",
  ".ico",
  ".webp",
  ".mp4",
  ".mov",
  ".avi",
  ".otf",
  ".ttf",
  ".woff",
  ".woff2",
  ".eot",
  ".mp3",
  ".wav",
  ".zip",
  ".tar",
  ".gz",
  ".map",
  ".min.js",
  ".min.css",
  ".tsbuildinfo",
]);

const DOC_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
]);

async function collectFiles(
  dir: string,
  includeDocs: boolean,
  maxFiles: number = 300
): Promise<{ files: string[]; hitLimit: boolean; unreadable: string[]; excluded: Record<string, number> }> {
  const files: string[] = [];
  const unreadable: string[] = [];
  const excluded: Record<string, number> = {};
  let hitLimit = false;
  const countExcluded = (reason: string) => { excluded[reason] = (excluded[reason] ?? 0) + 1; };

  async function walk(current: string) {
    if (files.length >= maxFiles) { hitLimit = true; return; }

    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      unreadable.push(path.relative(dir, current) || ".");
      return;
    }

    for (const entry of entries) {
      if (files.length >= maxFiles) { hitLimit = true; break; }

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) countExcluded("ignored directories");
        else if (entry.name.startsWith(".")) countExcluded("hidden directories");
        else {
          await walk(path.join(current, entry.name));
        }
      } else if (entry.isFile()) {
        if (IGNORED_FILES.has(entry.name)) { countExcluded("ignored files"); continue; }

        const ext = path.extname(entry.name).toLowerCase();
        if (ASSET_OR_BINARY_EXTENSIONS.has(ext) || /\.min\.(?:js|css)$/i.test(entry.name)) { countExcluded("binary or generated assets"); continue; }
        if (!includeDocs && DOC_EXTENSIONS.has(ext)) { countExcluded("documentation files"); continue; }

        files.push(path.join(current, entry.name));
      }
    }
  }

  await walk(dir);
  return { files, hitLimit, unreadable, excluded };
}

export async function grepCode(
  params: GrepParams,
  cwd: string = process.cwd()
): Promise<ToolResult> {
  if (!params.pattern) {
    throw new Error("Missing required parameter: pattern");
  }

  const rawPath = params.searchPath || ".";
  const targetPath = resolvePath(rawPath, cwd);

  if (!(await exists(targetPath))) {
    throw new Error(`Search path not found: ${rawPath}`);
  }

  const stat = await fs.stat(targetPath);
  const includeDocs = Boolean(params.includeDocs) || !stat.isDirectory();
  const collection = stat.isDirectory()
    ? await collectFiles(targetPath, includeDocs)
    : { files: [targetPath], hitLimit: false, unreadable: [] as string[], excluded: {} as Record<string, number> };
  const filePaths = collection.files;

  const flags = params.caseSensitive ? "g" : "gi";
  let regex: RegExp;
  try {
    regex = new RegExp(params.pattern, flags);
  } catch (error) {
    throw new Error(`Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`);
  }

  const maxMatches = Math.min(params.maxMatches ?? 20, 50);
  let totalMatches = 0;
  let filesSearched = 0;
  const unreadableFiles = [...collection.unreadable];
  const resultsByFile = new Map<string, Array<{ lineNum: number; line: string }>>();

  for (const filePath of filePaths) {
    if (totalMatches >= maxMatches) break;

    try {
      const content = await fs.readFile(filePath, "utf-8");
      filesSearched++;
      const lines = content.split("\n");

      for (let i = 0; i < lines.length; i++) {
        if (totalMatches >= maxMatches) break;

        const line = lines[i];
        regex.lastIndex = 0;
        if (regex.test(line)) {
          const rel = path.relative(cwd, filePath) || path.basename(filePath);
          if (!resultsByFile.has(rel)) {
            resultsByFile.set(rel, []);
          }
          const matchIndex = line.search(regex);
          const trimmed = line.trimEnd();
          const start = Math.max(0, matchIndex - 48);
          const prefix = start > 0 ? "…" : "";
          const snippet = trimmed.slice(start, start + 120);
          resultsByFile.get(rel)!.push({
            lineNum: i + 1,
            line: `${prefix}${snippet}${trimmed.length > start + 120 ? "…" : ""}`,
          });
          totalMatches++;
        }
      }
    } catch {
      unreadableFiles.push(path.relative(targetPath, filePath) || path.basename(filePath));
    }
  }

  const complete = !collection.hitLimit && unreadableFiles.length === 0 && Object.keys(collection.excluded).length === 0 && totalMatches < maxMatches;
  const excludedSummary = Object.entries(collection.excluded).map(([reason, count]) => `${count} ${reason}`).join(", ") || "none excluded";
  const coverage = `Coverage: ${filesSearched} files searched; ${unreadableFiles.length} unreadable; ${excludedSummary}; ${collection.hitLimit ? "file limit reached; " : ""}${totalMatches >= maxMatches ? "match limit reached; " : ""}complete=${complete}.`;
  if (resultsByFile.size === 0) {
    return { output: `No matches found for "${params.pattern}" in ${rawPath}.\n${coverage}`, metadata: { complete, filesSearched, unreadableFiles, excluded: collection.excluded, hitFileLimit: collection.hitLimit } };
  }

  const outputLines: string[] = [];
  for (const [file, matches] of resultsByFile.entries()) {
    outputLines.push(`${file}:`);
    for (const match of matches) {
      outputLines.push(`  ${match.lineNum}: ${match.line}`);
    }
  }

  if (totalMatches >= maxMatches) {
    outputLines.push(`\n[Reached limit of ${maxMatches} matches. Narrow pattern or searchPath for deeper results]`);
  }

  outputLines.push(`\n${coverage}`);
  return { output: outputLines.join("\n"), metadata: { complete, filesSearched, unreadableFiles, excluded: collection.excluded, hitFileLimit: collection.hitLimit } };
}

export function createGrepTool(cwd: string = process.cwd()): ToolDefinition {
  return {
    name: "grep_code",
    description:
      "Fast code search across files in a directory or file. Automatically skips node_modules, build dirs, lockfiles, and git directories. Returns line numbers and snippets with matching lines. Far more token-efficient than bash grep.",
    parameters: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          description: "Search query or regular expression to match",
        },
        searchPath: {
          type: "string",
          description:
            "Path to file or directory to search (defaults to current directory)",
        },
        caseSensitive: {
          type: "boolean",
          description: "Whether search is case-sensitive (defaults to false)",
        },
        maxMatches: {
          type: "number",
          description: "Maximum total matches to return (defaults to 20)",
        },
        includeDocs: {
          type: "boolean",
          description:
            "Whether to include markdown documentation files (.md, .txt) in search results (defaults to false)",
        },
      },
      required: ["pattern"],
    },
    execute: async (params: Record<string, any>) => {
      try {
        return await grepCode(params as unknown as GrepParams, cwd);
      } catch (err: unknown) {
        return `Error: ${formatError(err)}`;
      }
    },
  };
}

const execSearch = promisify(execFile);

export function createRipgrepTool(cwd: string = process.cwd()): ToolDefinition {
  return {
    name: "grep_code",
    description: "Search file contents with ripgrep (rg). Returns paths, line numbers, and matching text. Use a single regex with | for related clues. Request independent searches alongside read_file, list_dir, or outline_code in the same response.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, description: "Ripgrep regex. Uses smart case." },
        searchPath: { type: "string", description: "File or directory to search. Defaults to the workspace." },
        globs: { type: "array", items: { type: "string" }, description: "Optional ripgrep path filters, such as *.ts or !test/**." },
        maxMatches: { type: "integer", minimum: 1, maximum: 100, description: "Total matching lines to return. Defaults to 30." },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async ({ pattern, searchPath = ".", globs = [], maxMatches = 30 }, _cwd, signal) => {
      const relative = path.relative(cwd, resolvePath(searchPath, cwd));
      const target = !relative ? "." : path.isAbsolute(relative) ? relative : `.${path.sep}${relative}`;
      const args = [
        "--no-config", "--color", "never", "--no-heading", "--with-filename", "--null", "--line-number", "--smart-case",
        "--max-columns", "240", "--max-columns-preview", "--max-count", String(maxMatches),
        ...globs.flatMap((glob: string) => ["--glob", glob]),
        "--regexp", pattern, "--", target,
      ];

      let stdout: string;
      let truncated = false;
      try {
        ({ stdout } = await execSearch("rg", args, { cwd, signal, timeout: 15_000, maxBuffer: 64 * 1024 }));
      } catch (error) {
        const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean };
        if (signal?.aborted) return { output: "Search cancelled.", status: "cancelled", metadata: { effect: "none" } };
        if (failure.code === "ENOENT") return { output: "Ripgrep (rg) is unavailable on PATH.", status: "unavailable" };
        if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && failure.stdout) {
          stdout = failure.stdout.slice(0, failure.stdout.lastIndexOf("\n") + 1);
          truncated = true;
        } else if (Number(failure.code) === 1 && !failure.stderr) {
          return `No matches found in ${searchPath}.`;
        } else if (failure.killed) {
          return { output: "Ripgrep search timed out. Narrow the search path or pattern.", status: "timed_out" };
        } else {
          return { output: `Ripgrep search failed: ${failure.stderr?.trim() || formatError(error)}`, status: "error" };
        }
      }

      const lines = stdout.trimEnd().split("\n");
      const capped = truncated || lines.length >= maxMatches;
      const content: string[] = [];
      let previousFile: string | undefined;
      for (const line of lines.slice(0, maxMatches)) {
        const separator = line.indexOf("\0");
        if (separator < 0) continue;
        const file = line.slice(0, separator);
        if (file !== previousFile) content.push(`${file}:`);
        content.push(`  ${line.slice(separator + 1).replace(":", ": ")}`);
        previousFile = file;
      }
      if (capped) content.push("[Search output limited. Narrow the path or pattern for more matches.]");
      return content.join("\n");
    },
  };
}
