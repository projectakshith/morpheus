import type { CommandContext, CommandHandler } from "./types";
import type { Thread } from "../core/thread";
import { randomUUID } from "node:crypto";

function show(ctx: CommandContext, response: string): void {
  const thread: Thread = {
    id: `autopilot_${randomUUID()}`, index: ctx.threadsCount + 1, prompt: ctx.taskText,
    response, isStreaming: false, isExpanded: false, steps: [], status: "completed", stepCount: 0, startTime: Date.now(),
  };
  ctx.setPromptHistory((history) => [...history, ctx.taskText]);
  ctx.setThreads((threads) => [...threads, thread]);
}

export const autopilotCommand: CommandHandler = {
  name: "autopilot",
  description: "Run a goal unattended with the MacBook lid closed",
  aliases: ["/autopilot"],
  matches: (text) => /^\/autopilot(?:\s|$)/i.test(text),
  async execute(text, ctx) {
    const mode = ctx.autopilot;
    if (!mode) { show(ctx, "Autopilot is unavailable in this host."); return true; }
    const argument = text.replace(/^\/autopilot\s*/i, "").trim();
    const action = argument.toLowerCase();
    try {
      if (action === "setup") {
        show(ctx, "Setting up closed-lid autopilot. macOS may ask for a one-time administrator approval to install Morpheus’s power helper. Morpheus never sees your password.");
        show(ctx, await mode.setup());
      } else if (action === "uninstall") {
        await mode.setEnabled(false);
        show(ctx, await mode.uninstall());
      } else if (action === "status") {
        show(ctx, `Autopilot ${mode.enabled ? "on" : "off"} · closed-lid protection ${mode.closedLidReady ? "confirmed" : "inactive"}.\n${await mode.powerStatus()}`);
      } else if (action === "off" || (!argument && mode.enabled)) {
        await mode.setEnabled(false);
        show(ctx, "Autopilot off. Active work cancelled and normal sleep restoration requested.");
      } else if (action === "help") {
        show(ctx, "Run `/autopilot setup` once, then `/autopilot on` and enter a goal, or `/autopilot <goal>` to start immediately. `/autopilot status` shows confirmed power protection; `/autopilot off` stops work and restores sleep. The display can sleep and no external monitor is needed. Autopilot ends when the goal and queued work finish, or after eight hours. Keep the Mac ventilated; battery operation stops at 15%.");
      } else {
        await mode.setEnabled(true);
        const access = mode.permissionMode === "fullAccess" ? "full access" : "guarded access";
        show(ctx, `Autopilot on · closed-lid protection confirmed by macOS · ${access}. You can close the lid; the display may sleep while work continues. Normal sleep returns when work finishes or you use \`/autopilot off\`.` + (action === "on" || !argument ? "\nEnter the goal you want completed." : ""));
        if (argument && action !== "on") mode.startGoal(argument);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
        show(ctx, `Autopilot: ${message}${/ENOENT|ECONNREFUSED/.test(message) ? "\nRun `/autopilot setup` once to install the closed-lid helper, then `/autopilot on`." : ""}`);
    }
    return true;
  },
};
