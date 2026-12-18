import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

/**
 * Provider tool resolution and installation planning.
 *
 * A provider names a logical tool, not a path. This module answers three
 * questions the runtime must never guess:
 *
 *   1. Is the tool present on this host, and which binary is it?
 *   2. If it demands an environment (JAVA_HOME, ANDROID_HOME, a wordlist
 *      directory), what is it right now?
 *   3. If it is absent, what is the exact command that installs it here?
 *
 * Nothing here installs anything. A plan is produced, the operator approves,
 * and the approved command runs through the bounded process runner.
 */

export type HostPlatform = "darwin" | "linux" | "win32";
export type HostArch = "arm64" | "x64" | "other";

export interface HostProfile {
  platform: NodeJS.Platform;
  arch: string;
  /** Where a per-user install may write without elevation. */
  userBinDir: string;
  /** Where an elevated install would write; used only to describe a plan. */
  systemBinDir: string;
  /** True when the operator can install into userBinDir without sudo. */
  canInstallWithoutElevation: boolean;
}

export function detectHost(env: NodeJS.ProcessEnv = process.env): HostProfile {
  const platform = process.platform;
  const home = os.homedir();
  const userBinDir = platform === "win32"
    ? path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Morpheus", "tools")
    : path.join(home, ".local", "bin");
  return {
    platform,
    arch: process.arch,
    userBinDir,
    systemBinDir: platform === "win32" ? "C:\\ProgramData\\Morpheus\\tools" : "/usr/local/bin",
    canInstallWithoutElevation: true,
  };
}

export type PackageManager = "brew" | "apt" | "dnf" | "pacman" | "choco" | "winget" | "go" | "pipx" | "npm" | "sdkmanager" | "manual";

export interface InstallPlan {
  /** Logical tool name the provider asked for. */
  tool: string;
  packageManager: PackageManager | null;
  /** Complete command line, already split; never a shell string. */
  argv: string[] | null;
  /** Residual human step when no automatic manager covers this host. */
  manualInstructions?: string;
  /** What the install unit is, for the consent record. */
  description: string;
  /** Approximate download size when known, else null. */
  estimatedBytes: number | null;
  requiresElevation: boolean;
  /** Post-install verification the runtime will run automatically. */
  verify: { executable: string; versionArgs: string[] } | null;
}

export interface ToolRequirement {
  tool: string;
  /** Executable names to try, in order. */
  executables: string[];
  versionArgs: string[];
  /**
   * Fingerprint of this tool's own version banner. Used to reject a PATH name
   * collision — several unrelated programs share names with security tools.
   * The first capture group must contain the version.
   */
  versionPattern?: RegExp;
  /** Environment variables the tool cannot run without. */
  requiredEnv?: readonly string[];
  /** Package name per manager when it differs from the tool name. */
  packages?: Partial<Record<PackageManager, string>>;
  /** Absolute-location probes for tools that live inside an SDK. */
  sdkRelativePaths?: readonly string[];
  /** Environment variable that roots those SDK-relative paths. */
  sdkRootEnv?: readonly string[];
  description: string;
  estimatedBytes?: number;
  /** Manual instructions per platform when no manager applies. */
  manual?: Partial<Record<HostPlatform, string>>;
}

export interface ResolvedTool {
  tool: string;
  /** Absolute path when found, else null. */
  executablePath: string | null;
  /** Bare name handed to spawn when executablePath is null but PATH may resolve it. */
  executable: string;
  /** Environment entries this tool needs, resolved to real values. */
  env: Record<string, string>;
  /** Environment variables that were demanded but absent. */
  missingEnv: string[];
  /** How the path was found. */
  source: "path" | "sdk" | "explicit" | "not-found";
  notes: string[];
}

const HOST_PATH_SEP = path.delimiter;

/** Removes ANSI SGR/CSI sequences so banner parsing sees plain text. */
export function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007]*\u0007/g, "");
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Per-user install locations that are never on a non-login PATH.
 *
 *   pip install --user  -> ~/Library/Python/<X.Y>/bin (macOS)
 *                       -> ~/.local/bin           (Linux)
 *   pipx install        -> ~/.local/bin           (both)
 *
 * A tool that is genuinely installed must not resolve as not-found merely
 * because the operator's interactive shell profile was never sourced.
 */
function perUserBinDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? os.homedir();
  const dirs: string[] = [path.join(home, ".local", "bin")];
  if (process.platform === "darwin") {
    const pythonRoot = path.join(home, "Library", "Python");
    try {
      for (const version of fs.readdirSync(pythonRoot)) {
        const bin = path.join(pythonRoot, version, "bin");
        if (fs.existsSync(bin)) dirs.push(bin);
      }
    } catch { /* no per-user pip installs on this host */ }
  } else if (process.platform === "win32") {
    const base = env.APPDATA ?? path.join(home, "AppData", "Roaming");
    dirs.push(path.join(base, "Python", "Scripts"));
  }
  return dirs;
}

/** Searches PATH plus common per-user and vendor locations. */
export function findOnPath(executables: readonly string[], env: NodeJS.ProcessEnv = process.env): string | null {
  const home = env.HOME ?? os.homedir();
  const directories = (env.PATH ?? "").split(HOST_PATH_SEP).filter(Boolean).map(entry => {
    // A PATH entry may legitimately contain a leading ~ in an interactive shell.
    return entry.startsWith("~") ? path.join(home, entry.slice(1)) : entry;
  });
  const extra = process.platform === "darwin"
    ? ["/opt/homebrew/bin", "/usr/local/bin", "/opt/homebrew/sbin", "/Applications"]
    : process.platform === "linux"
      ? ["/usr/local/bin", "/usr/bin", "/snap/bin"]
      : [];
  const searchOrder = [
    ...directories,
    ...extra,
    // Lowest priority: a per-user install must not shadow an explicit PATH tool.
    ...perUserBinDirs(env),
  ];
  for (const directory of searchOrder) {
    for (const name of executables) {
      for (const suffix of process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""]) {
        const candidate = path.join(directory, `${name}${suffix}`);
        if (isExecutableFile(candidate)) return candidate;
      }
    }
  }
  return null;
}

/** Discovers a Java runtime without relying on the operator's shell profile. */
export function findJavaHome(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = [];
  if (env.JAVA_HOME) candidates.push(env.JAVA_HOME);
  if (process.platform === "darwin") {
    for (const root of ["/opt/homebrew/opt", "/usr/local/opt"]) {
      try {
        for (const entry of fs.readdirSync(root)) {
          if (!entry.startsWith("openjdk")) continue;
          const home = path.join(root, entry, "libexec", "openjdk.jdk", "Contents", "Home");
          if (fs.existsSync(path.join(home, "bin", "java"))) candidates.push(home);
        }
      } catch { /* root absent on this host */ }
    }
    const macHome = "/Library/Java/JavaVirtualMachines";
    try {
      for (const entry of fs.readdirSync(macHome)) {
        const home = path.join(macHome, entry, "Contents", "Home");
        if (fs.existsSync(path.join(home, "bin", "java"))) candidates.push(home);
      }
    } catch { /* no system JDKs */ }
  } else if (process.platform === "linux") {
    for (const base of ["/usr/lib/jvm", path.join(os.homedir(), ".sdkman", "candidates", "java")]) {
      try {
        for (const entry of fs.readdirSync(base)) {
          const home = path.join(base, entry);
          if (fs.existsSync(path.join(home, "bin", "java"))) candidates.push(home);
        }
      } catch { /* base absent */ }
    }
  }
  const java = findOnPath(["java"], env);
  if (java) candidates.push(path.dirname(path.dirname(java)));
  return candidates.find(isJavaHome) ?? null;
}

function isJavaHome(candidate: string): boolean {
  return fs.existsSync(path.join(candidate, "bin", "java")) || fs.existsSync(path.join(candidate, "bin", "java.exe"));
}

/** The SDK root, if the standard variables or default install locations resolve one. */
export function findAndroidSdkHome(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates: string[] = [];
  for (const key of ["ANDROID_HOME", "ANDROID_SDK_ROOT"]) {
    if (env[key]) candidates.push(env[key]!);
  }
  const home = os.homedir();
  if (process.platform === "darwin") candidates.push(path.join(home, "Library", "Android", "sdk"));
  if (process.platform === "linux") candidates.push(path.join(home, "Android", "Sdk"), path.join(home, "Android", "sdk"));
  if (process.platform === "win32" && env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, "Android", "Sdk"));
  candidates.push("/opt/homebrew/share/android-commandlinetools", "/usr/lib/android-sdk");
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
}

/**
 * Picks the newest installed build-tools revision, because Android ships a new
 * directory per version and the numeric order is not lexicographic.
 */
export function findAndroidBuildTools(sdkHome: string): string | null {
  const base = path.join(sdkHome, "build-tools");
  let entries: string[];
  try { entries = fs.readdirSync(base); } catch { return null; }
  const parsed = entries
    .map(name => ({ name, version: name.split(".").map(part => Number.parseInt(part, 10)) }))
    .filter(item => item.version.every(Number.isInteger))
    .sort((left, right) => {
      for (let index = 0; index < Math.max(left.version.length, right.version.length); index += 1) {
        const difference = (right.version[index] ?? 0) - (left.version[index] ?? 0);
        if (difference !== 0) return difference;
      }
      return 0;
    });
  return parsed.length ? path.join(base, parsed[0].name) : null;
}

/**
 * Resolves a tool requirement against this host. Resolution never throws: an
 * absent tool yields `executablePath: null` and the runtime turns that into an
 * actionable prerequisite or an install plan.
 */
export function resolveTool(
  requirement: ToolRequirement,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedTool {
  const notes: string[] = [];
  const resolvedEnv: Record<string, string> = {};
  const missingEnv: string[] = [];

  const javaHome = findJavaHome(env);
  if (javaHome) resolvedEnv.JAVA_HOME = javaHome;
  const sdkHome = findAndroidSdkHome(env);
  if (sdkHome) {
    resolvedEnv.ANDROID_HOME = sdkHome;
    resolvedEnv.ANDROID_SDK_ROOT = sdkHome;
  }

  for (const name of requirement.requiredEnv ?? []) {
    const value = name === "JAVA_HOME" ? javaHome : name === "ANDROID_HOME" ? sdkHome : env[name];
    if (!value) missingEnv.push(name);
  }

  let executablePath: string | null = null;
  let source: ResolvedTool["source"] = "not-found";

  // SDK-relative paths win: they are the authoritative binary for their tool.
  if (requirement.sdkRelativePaths?.length) {
    const roots = (requirement.sdkRootEnv ?? []).map(name => (name === "ANDROID_HOME" ? sdkHome : env[name])).filter(Boolean) as string[];
    for (const root of roots) {
      for (const relative of requirement.sdkRelativePaths) {
        const buildTools = findAndroidBuildTools(root);
        const bases = buildTools ? [buildTools, root] : [root];
        for (const base of bases) {
          const candidate = path.join(base, relative);
          if (isExecutableFile(candidate)) { executablePath = candidate; source = "sdk"; break; }
        }
        if (executablePath) break;
      }
      if (executablePath) break;
    }
    if (!executablePath && !sdkHome) notes.push("no Android SDK located; set ANDROID_HOME");
  }

  if (!executablePath) {
    const found = findOnPath(requirement.executables, env);
    if (found) { executablePath = found; source = "path"; }
  }

  if (executablePath && source === "sdk" && sdkHome) {
    const buildTools = findAndroidBuildTools(sdkHome);
    if (buildTools) notes.push(`using build-tools ${path.basename(buildTools)}`);
  }
  if (!executablePath) notes.push(`${requirement.executables.join(" / ")} not found on PATH or in any known SDK location`);
  if (missingEnv.length) notes.push(`missing environment: ${missingEnv.join(", ")}`);

  return {
    tool: requirement.tool,
    executablePath,
    executable: executablePath ?? requirement.executables[0],
    env: resolvedEnv,
    missingEnv,
    source,
    notes,
  };
}

const MANAGER_PROBE_ORDER: PackageManager[] = ["brew", "apt", "dnf", "pacman", "choco", "winget"];

/** Returns the package managers actually present on this host. */
export function availablePackageManagers(env: NodeJS.ProcessEnv = process.env): PackageManager[] {
  const available: PackageManager[] = [];
  const probe: Record<string, PackageManager> = {
    brew: "brew", apt: "apt", "apt-get": "apt", dnf: "dnf", yum: "dnf", pacman: "pacman",
    choco: "choco", winget: "winget", go: "go", pipx: "pipx", npm: "npm", sdkmanager: "sdkmanager",
  };
  for (const [executable, manager] of Object.entries(probe)) {
    if (available.includes(manager)) continue;
    if (findOnPath([executable], env)) available.push(manager);
  }
  return MANAGER_PROBE_ORDER.filter(manager => available.includes(manager))
    .concat(available.filter(manager => !MANAGER_PROBE_ORDER.includes(manager)));
}

function managerInstallArgv(manager: PackageManager, pkg: string): string[] | null {
  switch (manager) {
    case "brew": return ["brew", "install", pkg];
    case "apt": return ["sudo", "apt-get", "install", "-y", pkg];
    case "dnf": return ["sudo", "dnf", "install", "-y", pkg];
    case "pacman": return ["sudo", "pacman", "-S", "--noconfirm", pkg];
    case "choco": return ["choco", "install", "-y", pkg];
    case "winget": return ["winget", "install", "--silent", "--accept-package-agreements", "--accept-source-agreements", pkg];
    case "go": return ["go", "install", pkg];
    case "pipx": return ["pipx", "install", pkg];
    case "npm": return ["npm", "install", "-g", pkg];
    case "sdkmanager": return ["sdkmanager", pkg];
    default: return null;
  }
}

/**
 * Produces the install plan for an absent tool on this host. Returns a plan
 * with `argv: null` plus manual instructions when no manager covers the tool;
 * every plan carries the verification the runtime will run afterwards.
 */
export function planInstall(
  requirement: ToolRequirement,
  host: HostProfile = detectHost(),
  env: NodeJS.ProcessEnv = process.env,
): InstallPlan {
  const managers = availablePackageManagers(env);
  const verify = { executable: requirement.executables[0], versionArgs: requirement.versionArgs };

  for (const manager of managers) {
    const pkg = requirement.packages?.[manager];
    if (!pkg) continue;
    const argv = managerInstallArgv(manager, pkg);
    if (!argv) continue;
    const requiresElevation = argv[0] === "sudo";
    return {
      tool: requirement.tool,
      packageManager: manager,
      argv,
      description: `Install ${requirement.tool} with ${manager} (${pkg}).`,
      estimatedBytes: requirement.estimatedBytes ?? null,
      requiresElevation,
      verify,
    };
  }

  const platform = host.platform === "darwin" ? "darwin" : host.platform === "linux" ? "linux" : "win32";
  return {
    tool: requirement.tool,
    packageManager: null,
    argv: null,
    manualInstructions: requirement.manual?.[platform]
      ?? `Place ${requirement.executables[0]} on PATH (one of: ${requirement.executables.join(", ")}). No automatic installer is defined for this host.`,
    description: `No supported package manager can install ${requirement.tool} on this host.`,
    estimatedBytes: requirement.estimatedBytes ?? null,
    requiresElevation: false,
    verify,
  };
}

export type VersionState = "validated" | "available" | "unavailable" | "wrong-binary";

export interface VersionCheck {
  tool: string;
  state: VersionState;
  version?: string;
  reason?: string;
}

/**
 * Runs a tool's version command and classifies the result.
 *
 * `expectPattern` guards against a name collision on PATH: several unrelated
 * programs share names with security tools, so a version string that does not
 * match the expected shape is reported as `wrong-binary` rather than trusted.
 */
export async function checkToolVersion(
  resolved: ResolvedTool,
  versionArgs: readonly string[],
  expectPattern?: RegExp,
  timeoutMs = 15_000,
): Promise<VersionCheck> {
  if (!resolved.executablePath) {
    return { tool: resolved.tool, state: "unavailable", reason: `not installed: ${resolved.executable}` };
  }
  if (resolved.missingEnv.length) {
    return {
      tool: resolved.tool,
      state: "unavailable",
      reason: `missing environment: ${resolved.missingEnv.join(", ")}`,
    };
  }

  const result = await new Promise<{ code: number | null; stdout: string; stderr: string; error?: string }>(resolve => {
    let settled = false;
    const finish = (value: { code: number | null; stdout: string; stderr: string; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const child = spawn(resolved.executablePath!, [...versionArgs], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...resolved.env },
    });
    let stdout = "";
    let stderr = "";
    const cap = 64 * 1024;
    child.stdout?.on("data", (chunk: Buffer) => { if (stdout.length < cap) stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < cap) stderr += chunk.toString("utf8"); });
    child.once("error", error => finish({ code: null, stdout, stderr, error: error.message }));
    child.once("close", code => finish({ code, stdout, stderr }));
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      finish({ code: null, stdout, stderr, error: `version check exceeded ${timeoutMs}ms` });
    }, timeoutMs);
  });

  if (result.error) {
    return { tool: resolved.tool, state: "unavailable", reason: result.error };
  }
  const text = stripAnsi(`${result.stdout}\n${result.stderr}`).trim();
  let version: string | undefined;
  if (expectPattern) {
    // Reset lastIndex: a caller-supplied /g pattern would otherwise be sticky.
    expectPattern.lastIndex = 0;
    const match = expectPattern.exec(text);
    if (match) {
      version = match.slice(1).find(group => typeof group === "string" && group.length > 0);
    }
  }

  if (expectPattern && version === undefined) {
    return {
      tool: resolved.tool,
      state: "wrong-binary",
      reason: `version output did not match ${expectPattern}; this path likely holds a different program: ${resolved.executablePath}`,
    };
  }
  if (result.code !== 0 && !version) {
    return { tool: resolved.tool, state: "unavailable", reason: text.slice(0, 300) || `exit ${result.code}` };
  }
  return version
    ? { tool: resolved.tool, state: "validated", version }
    : { tool: resolved.tool, state: "available", reason: "version not reported by this build" };
}

/** Ensures a directory exists for tools that need a writable wordlist/artifact root. */
export async function ensureDirectory(directory: string): Promise<string> {
  await fsp.mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}

/** Default wordlist root the runtime offers to ffuf-family providers. */
export function defaultWordlistRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.MORPHEUS_WORDLIST_DIR ?? path.join(os.homedir(), ".morpheus", "wordlists");
}
