import net from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";

const execFileAsync = promisify(execFile);
export const POWER_LABEL = "com.morpheus.power-helper";
export const POWER_HELPER_VERSION = 4;
export const POWER_SOCKET = `/var/run/${POWER_LABEL}.sock`;
const HELPER = `/Library/PrivilegedHelperTools/${POWER_LABEL}`;
const PLIST = `/Library/LaunchDaemons/${POWER_LABEL}.plist`;

interface Reply {
  ok: boolean; error?: string; token?: string; sleepDisabled?: number; leases?: number; version?: number;
  enabled?: boolean; until?: number | null; remainingSeconds?: number | null; otherLeases?: number;
}
export interface PowerLease { release(): Promise<void> }
export type PowerRequest = (body: Record<string, unknown>) => Promise<Reply>;

export function powerRequest(body: Record<string, unknown>, socketPath = POWER_SOCKET): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let data = "";
    let settled = false;
    const finish = (error?: Error, response?: Reply) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(response!);
    };
    socket.setTimeout(4_000, () => finish(new Error("Morpheus power helper did not respond")));
    socket.once("connect", () => socket.write(`${JSON.stringify(body)}\n`));
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8");
      if (data.length > 4096) { finish(new Error("Invalid power-helper response")); return; }
      if (!data.includes("\n")) return;
      try {
        const response = JSON.parse(data.slice(0, data.indexOf("\n"))) as Reply;
        if (!response.ok) finish(new Error(response.error ?? "Power helper rejected the request"));
        else finish(undefined, response);
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    });
    socket.once("error", (error) => finish(error));
    socket.once("end", () => { if (!settled) finish(new Error("Power helper closed without a response")); });
  });
}

export async function acquireClosedLid(
  onLost: (reason: string) => void,
  request: PowerRequest = powerRequest,
  intervalMs = 10_000,
): Promise<PowerLease> {
  const reply = await request({ action: "acquire" });
  if ((reply.version ?? 0) < POWER_HELPER_VERSION) {
    if (reply.token) await request({ action: "release", token: reply.token }).catch(() => {});
    throw new Error("The power helper needs the lid-close display fix. Turn off active power protection, run /awake setup, then enable autopilot again.");
  }
  if (!reply.token || reply.sleepDisabled !== 1) throw new Error("Closed-lid protection was not confirmed by macOS");
  let released = false;
  let renewing = false;
  const timer = setInterval(async () => {
    if (released || renewing) return;
    renewing = true;
    try {
      const response = await request({ action: "renew", token: reply.token });
      if (response.sleepDisabled !== 1) throw new Error("macOS closed-lid protection is no longer active");
    } catch (error) {
      if (!released) {
        released = true;
        clearInterval(timer);
        // Best effort release; the helper also expires this lease after 45 seconds.
        void request({ action: "release", token: reply.token }).catch(() => {});
        onLost(error instanceof Error ? error.message : String(error));
      }
    } finally { renewing = false; }
  }, intervalMs);
  timer.unref();
  return {
    async release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      await request({ action: "release", token: reply.token });
    },
  };
}

export async function closedLidStatus(): Promise<string> {
  if (process.platform !== "darwin") return "Closed-lid mode requires macOS.";
  try {
    const reply = await powerRequest({ action: "status" });
    return `Power helper installed · SleepDisabled=${reply.sleepDisabled} · ${reply.leases ?? 0} active session(s).`;
  } catch (error) {
    return `Power helper unavailable. Run /autopilot setup for the one-time macOS administrator approval. ${error instanceof Error ? error.message : String(error)}`;
  }
}

function shellQuote(value: string): string { return `'${value.replace(/'/g, "'\\''")}'`; }
function appleQuote(value: string): string { return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`; }

/** All privileged operations use fixed root-owned destinations and a fixed native binary. */
export function installationScript(binary: string, digest: string, uid: number): string {
  if (!/^[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(uid) || uid < 501) throw new Error("Invalid helper installation parameters");
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${POWER_LABEL}</string>
<key>ProgramArguments</key><array><string>${HELPER}</string><string>--uid</string><string>${uid}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>StandardOutPath</key><string>/var/log/${POWER_LABEL}.log</string>
<key>StandardErrorPath</key><string>/var/log/${POWER_LABEL}.log</string>
<key>ThrottleInterval</key><integer>5</integer>
</dict></plist>`;
  return `set -eu
/usr/bin/install -d -o root -g wheel -m 755 /Library/PrivilegedHelperTools
/usr/bin/install -o root -g wheel -m 755 ${shellQuote(binary)} ${shellQuote(`${HELPER}.new`)}
actual=$(/usr/bin/shasum -a 256 ${shellQuote(`${HELPER}.new`)} | /usr/bin/awk '{print $1}')
[ "$actual" = '${digest}' ] || { /bin/rm -f ${shellQuote(`${HELPER}.new`)}; exit 1; }
/bin/launchctl bootout system/${POWER_LABEL} >/dev/null 2>&1 || true
attempt=0
while /bin/launchctl print system/${POWER_LABEL} >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 50 ] || exit 1
  /bin/sleep 0.2
done
/bin/mv -f ${shellQuote(`${HELPER}.new`)} ${shellQuote(HELPER)}
/usr/bin/printf '%s' '${Buffer.from(plist).toString("base64")}' | /usr/bin/base64 -D > ${shellQuote(PLIST)}
/usr/sbin/chown root:wheel ${shellQuote(PLIST)}
/bin/chmod 644 ${shellQuote(PLIST)}
/bin/launchctl enable system/${POWER_LABEL}
attempt=0
until /bin/launchctl bootstrap system ${shellQuote(PLIST)}; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 10 ] || exit 1
  /bin/sleep 0.5
done`;
}

export async function setupClosedLid(options: { restartIdle?: boolean } = {}): Promise<string> {
  if (process.platform !== "darwin") throw new Error("Closed-lid autopilot requires macOS");
  try {
    const status = await powerRequest({ action: "status" });
    if ((status.version ?? 0) >= POWER_HELPER_VERSION) return "Morpheus power helper is already installed. Use /awake or /autopilot.";
    if (status.leases && !options.restartIdle) throw new Error("Turn off /awake and active autopilot sessions before updating the helper");
  } catch (error) {
    if (!(error instanceof Error) || !/ENOENT|ECONNREFUSED/.test(error.message)) throw error;
  }
  const root = path.join(os.homedir(), ".morpheus", "native");
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(root, "power-helper-"));
  try {
    const binary = path.join(staging, "morpheus-power-helper");
    const source = fileURLToPath(new URL("../../native/power-helper/main.swift", import.meta.url));
    await execFileAsync("/usr/bin/xcrun", ["swiftc", "-O", source, "-o", binary], { timeout: 120_000 });
    await execFileAsync(binary, ["--self-test"], { timeout: 10_000 });
    await execFileAsync("/usr/bin/codesign", ["--force", "--sign", "-", binary], { timeout: 10_000 });
    const digest = createHash("sha256").update(await fs.readFile(binary)).digest("hex");
    const script = installationScript(binary, digest, process.getuid!());
    // macOS owns the password/Touch ID prompt; Morpheus never sees credentials.
    try {
      await execFileAsync("/usr/bin/osascript", ["-e", `do shell script ${appleQuote(script)} with administrator privileges`], { timeout: 180_000 });
    } catch (error) {
      const failure = error as Error & { stderr?: string; killed?: boolean };
      if (failure.killed) throw new Error("macOS administrator authentication timed out. Run /awake setup and approve the system prompt to install the update.");
      const detail = failure.stderr?.trim().slice(0, 800);
      throw new Error(detail ? `macOS helper installation failed: ${detail}` : "macOS did not complete helper installation. Run /awake setup and approve the administrator prompt.");
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const status = await powerRequest({ action: "status" });
        if ((status.version ?? 0) >= POWER_HELPER_VERSION) return "Morpheus power helper installed and responding. Use /awake or /autopilot; closed-lid operation needs no external monitor.";
      } catch { /* launchd may still be starting */ }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Helper installed but did not start. Check /var/log/com.morpheus.power-helper.log");
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

export async function uninstallClosedLid(): Promise<string> {
  if (process.platform !== "darwin") throw new Error("Power helper requires macOS");
  const status = await powerRequest({ action: "status" });
  if (status.leases) throw new Error("Turn off /awake and autopilot in every session before removing the power helper");
  const script = `set -eu
/bin/launchctl bootout system/${POWER_LABEL}
if [ -e '/var/db/${POWER_LABEL}.json' ]; then
  echo 'Sleep restoration is pending; helper retained for recovery.' >&2
  /bin/launchctl bootstrap system ${shellQuote(PLIST)}
  exit 1
fi
/bin/rm -f ${shellQuote(PLIST)} ${shellQuote(HELPER)}`;
  await execFileAsync("/usr/bin/osascript", ["-e", `do shell script ${appleQuote(script)} with administrator privileges`], { timeout: 180_000 });
  return "Morpheus power helper removed. Normal macOS power management is in control.";
}
