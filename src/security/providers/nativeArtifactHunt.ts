import fs from "node:fs/promises";
import type { Dirent } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { observation, resolveInsideWorkspace } from "./types.js";
import type {
  DriverBuildContext,
  NormalizedObservation,
  ProviderDriver,
  ProviderInvocation,
  ProviderParseResult,
} from "./types.js";
import type { ToolRequirement } from "./toolRegistry.js";
import { extractSecretCandidates } from "./nativeJsMining.js";

/**
 * Native local artifact hunt.
 *
 * Walks a workspace subtree (operator-supplied target artifact, e.g. an
 * extracted webroot or a cloned repo) and reports remotely-reachable
 * leftovers by class: VCS metadata, env files, backups, database dumps,
 * archives, and key material filenames. Small text files are also scanned
 * for hard-coded secret candidates (fingerprinted only, same rule as the
 * JS miner). The walk never follows symlinks, never descends into `.git`
 * (reported once), and is bounded by file count and per-file read size.
 * Local-only: zero network requests.
 */

export type ArtifactClass =
  | "vcs-metadata"
  | "env-file"
  | "backup-file"
  | "database-dump"
  | "archive"
  | "key-material";

const MAX_READ_BYTES = 1024 * 1024;
const DEFAULT_MAX_FILES = 2000;
const MAX_FILES_CEILING = 10_000;
const MAX_DEPTH = 12;

const BACKUP_EXT = /\.(?:bak|old|orig|swp|swo|tmp|save|dist|backup)$/i;
const DUMP_EXT = /\.(?:sql|dump|mdb|sqlite3?|db)$/i;
const ARCHIVE_EXT = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar)$/i;
const KEY_BASENAME = /^(?:id_rsa|id_ed25519|id_ecdsa|id_dsa|.*\.pem|.*\.key|kubeconfig|\.npmrc|\.pypirc|\.netrc|credentials(?:\.json)?|.*\.p12|.*\.pfx)$/i;

/** Classifies a workspace-relative path, or null when it is unremarkable. */
export function classifyArtifactPath(relativePath: string): ArtifactClass | null {
  const normalized = relativePath.split(path.sep).join("/");
  const segments = normalized.split("/").filter(Boolean);
  const base = segments[segments.length - 1] ?? "";
  if (segments.includes(".git") || segments.includes(".svn") || segments.includes(".hg")) return "vcs-metadata";
  if (/^\.env(?:\..*)?$/.test(base)) return "env-file";
  if (KEY_BASENAME.test(base)) return "key-material";
  if (BACKUP_EXT.test(base) || base.endsWith("~")) return "backup-file";
  if (DUMP_EXT.test(base)) return "database-dump";
  if (ARCHIVE_EXT.test(base)) return "archive";
  return null;
}

function stringArrayArg(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => (typeof item === "string" ? item.trim() : "")).filter(Boolean))];
}

function pathsFrom(args: Record<string, unknown>, workspaceRoot: string): string[] {
  const raw = stringArrayArg(args, "paths");
  if (raw.length === 0) throw new Error("paths is required (1-8 workspace-relative files or directories).");
  if (raw.length > 8) throw new Error("paths accepts at most 8 entries per invocation.");
  return raw.map(candidate => resolveInsideWorkspace(workspaceRoot, candidate, "path"));
}

interface WalkState {
  filesSeen: number;
  truncated: boolean;
}

async function walk(
  root: string,
  absolute: string,
  depth: number,
  maxFiles: number,
  state: WalkState,
  out: string[],
): Promise<void> {
  if (out.length >= maxFiles || depth > MAX_DEPTH) {
    if (depth > MAX_DEPTH) state.truncated = true;
    return;
  }
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(absolute);
  } catch {
    return;
  }
  if (stat.isFile()) {
    state.filesSeen += 1;
    out.push(absolute);
    return;
  }
  if (!stat.isDirectory()) return;

  let entries: Dirent[];
  try {
    entries = await fs.readdir(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= maxFiles) { state.truncated = true; return; }
    if (entry.isSymbolicLink()) continue;
    const child = path.join(absolute, entry.name);
    const rel = path.relative(root, child);
    // Report VCS metadata once and never descend into it.
    if (entry.isDirectory() && (entry.name === ".git" || entry.name === ".svn" || entry.name === ".hg")) {
      state.filesSeen += 1;
      out.push(child);
      continue;
    }
    if (entry.isDirectory()) {
      await walk(root, child, depth + 1, maxFiles, state, out);
    } else if (entry.isFile()) {
      state.filesSeen += 1;
      out.push(child);
    }
  }
}

export const artifactHuntDriver: ProviderDriver = {
  id: "native-artifact-hunt",
  capability: "data.artifact-hunt",
  executable: "",
  parserVersion: "1",
  effects: ["observe"],
  displayName: "native artifact hunter",
  localOnly: true,
  schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      paths: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 1024 },
        minItems: 1,
        maxItems: 8,
        uniqueItems: true,
        description: "Workspace-relative files or directories to scan (e.g. an extracted webroot).",
      },
      maxFiles: { type: "integer", minimum: 1, maximum: MAX_FILES_CEILING },
    },
    required: ["paths"],
  },
  requestCeiling: () => 0,
  build(args, context: DriverBuildContext): ProviderInvocation {
    const resolved = pathsFrom(args, context.workspaceRoot);
    return {
      argv: [],
      targets: resolved.map(p => path.relative(context.workspaceRoot, p) || p),
      requests: 0,
      notes: ["local-only scan; no network requests, symlinks are not followed, .git is reported but never descended"],
    };
  },
  parse(): ProviderParseResult {
    // Unused: the native run returns its own result.
    return { observations: [], malformed: 0, notes: [] };
  },
  native: {
    async run({ args, workspaceRoot }): Promise<ProviderParseResult> {
      const root = workspaceRoot ?? process.cwd();
      const roots = pathsFrom(args, root);
      const maxFiles = Math.min(
        MAX_FILES_CEILING,
        Math.max(1, Number(args.maxFiles ?? DEFAULT_MAX_FILES) || DEFAULT_MAX_FILES),
      );

      const observations: NormalizedObservation[] = [];
      const notes: string[] = [];
      const state: WalkState = { filesSeen: 0, truncated: false };
      const files: string[] = [];

      for (const target of roots) {
        await walk(target, target, 0, maxFiles, state, files);
        if (files.length >= maxFiles) break;
      }

      let recordIndex = 0;
      for (const absolute of files) {
        const relative = path.relative(root, absolute).split(path.sep).join("/");
        const artifactClass = classifyArtifactPath(relative);
        const stat = await fs.stat(absolute).catch(() => null);
        if (!stat) continue;
        const sizeBytes = stat.size;

        let sha256: string | null = null;
        let truncatedRead = false;
        let secretCandidates: ReturnType<typeof extractSecretCandidates> = [];
        if (stat.isFile() && sizeBytes <= MAX_READ_BYTES) {
          const content = await fs.readFile(absolute).catch(() => null);
          if (content) {
            sha256 = createHash("sha256").update(content).digest("hex");
            secretCandidates = extractSecretCandidates(content.toString("utf8"));
          }
        } else if (stat.isFile()) {
          truncatedRead = true;
        }

        if (artifactClass || secretCandidates.length > 0) {
          observations.push(observation("artifact_hit", relative, {
            artifactClass: artifactClass ?? "secret-candidate",
            sizeBytes,
            ...(sha256 ? { sha256 } : {}),
            ...(truncatedRead ? { contentScanTruncated: true } : {}),
            ...(secretCandidates.length ? { secretCandidates } : {}),
          }, recordIndex));
        }
        recordIndex += 1;
      }

      if (state.truncated) notes.push(`walk truncated at ${maxFiles} files / depth ${MAX_DEPTH}; findings beyond the bound are unexamined`);
      notes.push(`scanned ${state.filesSeen} paths under ${roots.length} root(s); secret candidates are fingerprinted only`);
      return { observations, malformed: 0, notes };
    },
  },
};

/**
 * Native providers declare no executable. The executor branches on
 * `driver.native` and never resolves or spawns a binary for them.
 */
export const ARTIFACT_HUNT_REQUIREMENT: ToolRequirement = {
  tool: "native-artifact-hunt",
  executables: [],
  versionArgs: [],
  description: "In-process local artifact hunter; ships with the harness",
};
