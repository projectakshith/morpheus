import { randomUUID } from "node:crypto";
import { powerRequest, setupClosedLid, POWER_HELPER_VERSION, type PowerRequest } from "../autopilot/closedLid";
import type { CommandContext, CommandHandler } from "./types";

export const DEFAULT_AWAKE_SECONDS = 2 * 60 * 60;

export const AWAKE_PRESETS = [
  { name: "on", description: "Stay awake for 2 hours (default)" },
  { name: "30m", description: "Stay awake for 30 minutes" },
  { name: "1h", description: "Stay awake for 1 hour" },
  { name: "2h", description: "Stay awake for 2 hours" },
  { name: "4h", description: "Stay awake for 4 hours" },
  { name: "8h", description: "Stay awake for 8 hours" },
  { name: "forever", description: "Stay awake until /awake off" },
  { name: "status", description: "Check the shared awake timer" },
  { name: "off", description: "Cancel manual keep-awake protection" },
] as const;

export function parseAwakeDuration(argument: string): number | null {
  const value = argument.toLowerCase().trim().replace(/^on\s+/, "").replace(/\s+/g, "");
  if (["", "on"].includes(value)) return DEFAULT_AWAKE_SECONDS;
  if (["always", "forever"].includes(value)) return null;
  const match = /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(value);
  const seconds = match ? Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3] ?? 0) * 60 + Number(match[4] ?? 0) : NaN;
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 30 * 86400) {
    throw new Error("Use /awake for 2 hours, /awake forever for no time limit, or a duration such as /awake 30m or /awake 1h30m (1 second to 30 days).");
  }
  return seconds;
}

function show(ctx: CommandContext, response: string): void {
  ctx.setPromptHistory((history) => [...history, ctx.taskText]);
  ctx.setThreads((threads) => [...threads, {
    id: `awake_${randomUUID()}`, index: threads.length + 1, prompt: ctx.taskText,
    response, isStreaming: false, isExpanded: false, steps: [], status: "completed", stepCount: 0, startTime: Date.now(),
  }]);
}

export class AwakeCommand implements CommandHandler {
  readonly name = "awake";
  readonly description = "Keep this Mac awake independently, indefinitely or for a custom duration";
  readonly aliases = ["/awake"];
  constructor(private readonly request: PowerRequest = powerRequest, private readonly setup = setupClosedLid) {}
  matches(text: string): boolean { return /^\/awake(?:\s|$)/i.test(text); }
  async execute(text: string, ctx: CommandContext): Promise<boolean> {
    const argument = text.replace(/^\/awake\s*/i, "").trim();
    const action = argument.toLowerCase();
    try {
      if (action === "help") {
        show(ctx, "`/awake` or `/awake on` stays on for 2 hours by default, then turns off automatically. Use `/awake forever` explicitly for no time limit. Presets: `/awake 30m`, `/awake 1h`, `/awake 2h`, `/awake 4h`, `/awake 8h`. Custom durations such as `/awake 1h30m` also work. `/awake status` checks the timer; `/awake off` cancels it. A new duration replaces the old timer. This works across all Morpheus sessions and Mac apps, even after quitting Morpheus. Autopilot manages its own protection automatically; stopping either leaves the other's protection intact.");
        return true;
      }
      if (action === "setup") {
        show(ctx, "Setting up the shared Mac power helper. macOS may request administrator authentication.");
        show(ctx, await this.setup());
        return true;
      }
      // Validate durations before contacting or changing the system service.
      const seconds = ["status", "off"].includes(action) ? null : parseAwakeDuration(argument);
      const helper = await this.request({ action: "status" });
      // Older timer-capable helpers must still let users inspect/cancel a timer
      // before updating. Only new activation requires the display fix.
      const version = helper.version ?? 0;
      if (version < 3 || (version < POWER_HELPER_VERSION && !["status", "off"].includes(action))) throw new Error("Run /awake setup once to update the power helper for timers and lid-close display sleep.");
      const response = await this.request(action === "status"
        ? { action: "awake.status" }
        : action === "off" ? { action: "awake.stop" } : { action: "awake.start", seconds });
      if (!response.enabled) {
        show(ctx, `Awake off.${(response.otherLeases ?? 0) > 0 ? " Other active work still has automatic power protection." : " The previous sleep setting is restored."}`);
      } else {
        if (response.sleepDisabled !== 1) throw new Error("macOS has not confirmed closed-lid protection");
        const duration = response.until == null ? "no time limit · use /awake off to stop" : `until ${new Date(response.until * 1000).toLocaleString()} · ${Math.ceil((response.remainingSeconds ?? 0) / 60)} min remaining`;
        const display = version >= POWER_HELPER_VERSION ? "Closed-lid protection confirmed; the display can sleep." : "System keep-awake is active. Update the helper with /awake setup for the lid-close display fix.";
        show(ctx, `Awake on · ${duration}.\n${display} Applies across your Mac and stays active if you close Morpheus.${action !== "status" && seconds !== null ? " The timer replaces any previous /awake timer." : ""}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      show(ctx, `Awake: ${message}${/ENOENT|ECONNREFUSED/.test(message) ? "\nRun /awake setup to install the shared power helper." : ""}`);
    }
    return true;
  }
}

export const awakeCommand = new AwakeCommand();
