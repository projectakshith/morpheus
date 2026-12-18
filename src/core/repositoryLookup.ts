import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function hasGitMarker(directory: string): Promise<boolean> {
  const marker = await fs.stat(path.join(directory, ".git")).catch(() => undefined);
  return Boolean(marker?.isDirectory() || marker?.isFile());
}

type RepositoryLookup = { workspace: string } | { question: string };

/** Resolve a short request to inspect a local repository without enumerating project roots. */
export async function resolveRequestedRepository(prompt: string, cwd: string): Promise<RepositoryLookup | undefined> {
  const match = /^\s*((?:check|chk)\s+out|look\s+at|inspect|review)\s+(?:the\s+)?(?:(repo(?:sitory)?)\s+)?(.+?)\s*$/i.exec(prompt);
  if (!match) return;
  const suffix = /\s+repo(?:sitory)?[.!?]?$/i;
  const namedAsRepo = Boolean(match[2]) || suffix.test(match[3]);
  const checkoutRequest = /out$/i.test(match[1]);
  const target = match[3].replace(suffix, "").trim();
  const unquoted = target.replace(/[!?]$/, "").replace(/^`([^`]+)`$|^"([^"]+)"$|^'([^']+)'$/, "$1$2$3");
  const explicitPath = path.isAbsolute(unquoted) || /^(?:~|\.{1,2})\//.test(unquoted);
  const name = explicitPath ? unquoted : unquoted.replace(/\.$/, "");
  if (!explicitPath && !/^[\w-]+(?:\.[\w-]+)*$/.test(name)) return;

  const home = os.homedir();
  if (explicitPath) {
    const candidate = name.startsWith("~/") ? path.resolve(home, name.slice(2)) : path.resolve(cwd, name);
    if (await hasGitMarker(candidate)) {
      const workspace = await fs.realpath(candidate).catch(() => undefined);
      if (workspace) return { workspace };
    }
    if (namedAsRepo || checkoutRequest) {
      return { question: `I couldn’t find a Git checkout at ${JSON.stringify(name)}. Where is the local repo?` };
    }
    return;
  }

  // "Check out main" inside a repository can refer to a branch.
  for (let directory = path.resolve(cwd); ; directory = path.dirname(directory)) {
    if (await hasGitMarker(directory)) {
      if (path.basename(directory) === name) return { workspace: directory };
      if (!namedAsRepo) return;
      break;
    }
    if (directory === path.dirname(directory)) break;
  }

  const roots = new Set([cwd, home, ...["Developer", "Projects", "projects", "code", "src"].map(dir => path.join(home, dir))]);
  const matches = new Set((await Promise.all([...roots].map(async root => {
    const candidate = path.join(root, name);
    return await hasGitMarker(candidate) ? fs.realpath(candidate).catch(() => undefined) : undefined;
  }))).filter((directory): directory is string => directory !== undefined));
  if (matches.size === 1) return { workspace: [...matches][0] };
  if (matches.size === 0 && !namedAsRepo && !checkoutRequest) return;

  const targetDescription = matches.size
    ? `I found multiple local Git checkouts named ${JSON.stringify(name)}.`
    : `I couldn’t find a local Git checkout named ${JSON.stringify(name)} in the usual project folders.`;
  return { question: `${targetDescription} Which path should I use? Send \`check out /path/to/repo\`.` };
}
