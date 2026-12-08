import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Engagement } from "./engagement";

/**
 * Durable engagement workspace, on disk, in the operator's own tree.
 *
 * Morpheus used to keep everything in ~/.morpheus (state, evidence, reports) and
 * never created a working directory for the engagement itself. Operators work
 * out of ~/exploit with a fixed layout, so attack mode now materializes and
 * reuses exactly that layout and keeps a human-readable log inside it.
 */
export const ENGAGEMENTS_ROOT = process.env.MORPHEUS_EXPLOIT_ROOT
  ? path.resolve(process.env.MORPHEUS_EXPLOIT_ROOT)
  : path.join(os.homedir(), "exploit");

export const WORKSPACE_DIRS = [
  "workspace/recon",
  "workspace/recon/dns",
  "workspace/recon/subdomains",
  "workspace/recon/ports",
  "workspace/recon/http",
  "workspace/recon/tech",
  "workspace/recon/osint",
  "workspace/captures",
  "workspace/captures/responses",
  "workspace/captures/network",
  "workspace/captures/bundles",
  "workspace/captures/fuzzing",
  "workspace/scripts",
  "workspace/state",
  "workspace/testing",
  "vulns/confirmed",
  "vulns/potential",
  "vulns/research",
  "exploits/working",
  "exploits/attempted",
  "loot/credentials",
  "loot/data",
  "loot/findings",
  "loot/tokens",
  "loot/secrets",
  "artifacts",
  "evidence",
];

export interface EngagementWorkspace {
  dir: string;
  created: boolean;
  targetName: string;
}

export function sanitizeWorkspaceName(target: string): string {
  return target
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/\\:*?"<>|\s]+/g, "_")
    .replace(/[^a-z0-9._-]+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 80) || "engagement";
}

function stamp(now = new Date()): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

/** Pick the newest existing engagement directory for this target, else plan a new one. */
export async function findWorkspace(target: string, root: string = ENGAGEMENTS_ROOT): Promise<string | null> {
  const name = sanitizeWorkspaceName(target);
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch {
    return null;
  }
  const matches = entries.filter((entry) => entry === name || entry.endsWith(`_${name}`));
  if (matches.length === 0) return null;
  const withTimes = await Promise.all(matches.map(async (entry) => {
    const full = path.join(root, entry);
    const stat = await fs.stat(full).catch(() => null);
    return { full, mtime: stat?.mtimeMs ?? 0, isDir: stat?.isDirectory() ?? false };
  }));
  const usable = withTimes.filter((item) => item.isDir).sort((a, b) => b.mtime - a.mtime);
  return usable[0]?.full ?? null;
}

export async function ensureEngagementWorkspace(
  engagement: Engagement,
  options: { root?: string; now?: Date } = {}
): Promise<EngagementWorkspace> {
  const root = options.root ?? ENGAGEMENTS_ROOT;
  const name = sanitizeWorkspaceName(engagement.target);
  const existing = await findWorkspace(engagement.target, root);
  const dir = existing ?? path.join(root, `recon_${stamp(options.now)}_${name}`);
  const created = !existing;
  await fs.mkdir(dir, { recursive: true });
  for (const relative of WORKSPACE_DIRS) {
    await fs.mkdir(path.join(dir, relative), { recursive: true });
  }

  const scopeFile = path.join(dir, "SCOPE.md");
  if (!(await exists(scopeFile))) {
    await fs.writeFile(scopeFile, [
      `# Scope — ${engagement.target}`,
      "",
      `- engagement: ${engagement.id}`,
      `- autonomy: ${engagement.autonomy}`,
      `- authorized by: ${engagement.authorizedBy}`,
      `- hosts: ${engagement.allowedHosts.join(", ")}`,
      `- methods: ${engagement.allowedMethods.join(", ")}`,
      `- effects: ${engagement.permittedEffects.join(", ")}`,
      `- rate: ${engagement.maxRequestsPerSecond} rps · total requests ${engagement.maxTotalRequests}`,
      `- created: ${engagement.createdAt}`,
      `- expires: ${engagement.expiresAt}`,
      "",
    ].join("\n"), { encoding: "utf8", mode: 0o600 });
  }

  const logFile = path.join(dir, "continuous.md");
  if (!(await exists(logFile))) {
    await fs.writeFile(logFile, [
      "# Engagement log",
      "",
      `Target: ${engagement.target}`,
      `Engagement: ${engagement.id}`,
      `Autonomy: ${engagement.autonomy}`,
      "",
      "Append-only. INTENT before an action, RESULT after it.",
      "",
    ].join("\n"), { encoding: "utf8", mode: 0o600 });
  }
  try {
    await fs.chmod(dir, 0o700);
  } catch {
    // Best effort: the directory may live on a filesystem without POSIX modes.
  }
  return { dir, created, targetName: name };
}

const LOG_LOCK = new Map<string, Promise<void>>();

/** Append one bounded entry to continuous.md without interleaving concurrent writers. */
export async function appendContinuousLog(
  dir: string,
  entry: { kind: "intent" | "result" | "finding" | "note"; text: string; actor?: string }
): Promise<void> {
  const file = path.join(dir, "continuous.md");
  const previous = LOG_LOCK.get(file) ?? Promise.resolve();
  const next = previous.then(async () => {
    const line = `- ${new Date().toISOString()} · ${entry.kind}${entry.actor ? ` · ${entry.actor}` : ""} · ${entry.text.replace(/\s+/g, " ").slice(0, 2000)}`;
    await fs.appendFile(file, `${line}\n`, { encoding: "utf8" });
  }).catch(() => undefined);
  LOG_LOCK.set(file, next);
  await next;
}

/** Copy a normalized evidence record into the engagement workspace. */
export async function storeWorkspaceEvidence(
  dir: string,
  name: string,
  payload: unknown
): Promise<string> {
  const safe = name.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "evidence";
  const target = path.join(dir, "evidence", `${Date.now()}-${safe}.json`);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  return target;
}
