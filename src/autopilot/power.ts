import { spawn, type ChildProcess } from "node:child_process";

export const LID_NOTICE = "Display sleep is allowed. For closed-lid protection, use /autopilot inside Morpheus after /autopilot setup, or pass --closed-lid to this background command. Idle-sleep prevention alone does not cover closing the lid.";

/** A process-scoped assertion; no global power settings, display wake, or sudo. */
export async function keepAwake(
  warn: (message: string) => void,
  platform = process.platform,
  launch: typeof spawn = spawn,
): Promise<() => void> {
  if (platform !== "darwin") {
    warn("Automatic keep-awake is only supported on macOS; configure sleep prevention on this host.");
    return () => {};
  }
  let child: ChildProcess;
  try {
    child = launch("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
  } catch (error) {
    warn(`Could not prevent sleep: ${error instanceof Error ? error.message : String(error)}`);
    return () => {};
  }
  let stopping = false;
  child.on("error", (error) => warn(`Keep-awake failed: ${error.message}`));
  child.once("exit", () => { if (!stopping) warn("Keep-awake ended unexpectedly; this Mac may sleep."); });
  return () => { stopping = true; child.kill(); };
}
