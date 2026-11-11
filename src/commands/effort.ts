import type { CommandHandler, CommandContext } from "./types";
import type { Thread } from "../core/thread";
import { savePreferredReasoningEffort } from "../core/userSettings";

export const VALID_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type ReasoningEffortLevel = typeof VALID_EFFORTS[number];

export class EffortCommand implements CommandHandler {
  public readonly name = "effort";
  public readonly description = "Set or view model reasoning effort level (low, medium, high, xhigh, max)";
  public readonly aliases = ["/effort", "/reasoning", "/thinking"];

  public matches(trimmed: string): boolean {
    const lower = trimmed.toLowerCase();
    return (
      lower === "/effort" ||
      lower.startsWith("/effort ") ||
      lower === "/reasoning" ||
      lower.startsWith("/reasoning ") ||
      lower === "/thinking" ||
      lower.startsWith("/thinking ")
    );
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const parts = trimmed.split(/\s+/);
    const targetEffort = parts[1]?.toLowerCase();

    if (targetEffort) {
      if (!VALID_EFFORTS.includes(targetEffort as ReasoningEffortLevel)) {
        const switchThread: Thread = {
          id: `thread_${Date.now()}`,
          index: ctx.threadsCount + 1,
          prompt: ctx.taskText,
          response: `Invalid reasoning effort: \`${targetEffort}\`.\nSupported levels: \`low\`, \`medium\`, \`high\`, \`xhigh\`, \`max\`.`,
          isStreaming: false,
          steps: [],
          isExpanded: false,
          status: "completed",
          stepCount: 0,
          startTime: Date.now(),
          durationMs: 0,
        };
        ctx.setPromptHistory?.((prev) => [...prev, ctx.taskText]);
        ctx.setThreads((prev) => [...prev, switchThread]);
        return true;
      }

      ctx.setCurrentEffort?.(targetEffort);
      await savePreferredReasoningEffort(targetEffort).catch(() => {});

      const switchThread: Thread = {
        id: `thread_${Date.now()}`,
        index: ctx.threadsCount + 1,
        prompt: ctx.taskText,
        response: `Switched reasoning effort to: \`${targetEffort}\`\nAll future turns will route through Neo with this effort level.`,
        isStreaming: false,
        steps: [],
        isExpanded: false,
        status: "completed",
        stepCount: 0,
        startTime: Date.now(),
        durationMs: 0,
      };
      ctx.setPromptHistory?.((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [...prev, switchThread]);
      return true;
    }

    /* No argument: display current effort and options */
    const current = ctx.currentEffort || "medium";
    const switchThread: Thread = {
      id: `thread_${Date.now()}`,
      index: ctx.threadsCount + 1,
      prompt: ctx.taskText,
      response: `Current reasoning effort: \`${current}\`\nSupported levels: ${VALID_EFFORTS.map(e => e === current ? `**\`${e}\` (active)**` : `\`${e}\``).join(", ")}\n\nTo change, run: \`/effort <level>\` (e.g. \`/effort high\`)`,
      isStreaming: false,
      steps: [],
      isExpanded: false,
      status: "completed",
      stepCount: 0,
      startTime: Date.now(),
      durationMs: 0,
    };
    ctx.setPromptHistory?.((prev) => [...prev, ctx.taskText]);
    ctx.setThreads((prev) => [...prev, switchThread]);
    return true;
  }
}

export const effortCommand = new EffortCommand();
