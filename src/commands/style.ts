import type { CommandHandler, CommandContext } from "./types";
import type { Thread } from "../core/thread";
import type { RepresentationStyle } from "../core/representation";
import { loadRepresentationStyle, saveRepresentationStyle } from "../core/userSettings";

const STYLES: RepresentationStyle[] = ["off", "ste80", "hybrid"];

function isStyle(value: string): value is RepresentationStyle {
  return STYLES.includes(value as RepresentationStyle);
}

function responseThread(ctx: CommandContext, response: string): Thread {
  return {
    id: `thread_${Date.now()}`,
    index: ctx.threadsCount + 1,
    prompt: ctx.taskText,
    response,
    isStreaming: false,
    steps: [],
    isExpanded: false,
    status: "completed",
    stepCount: 0,
    startTime: Date.now(),
    durationMs: 0
  };
}

export class StyleCommand implements CommandHandler {
  public readonly name = "style";
  public readonly description = "Set representation style: off, ste80, or hybrid";
  public readonly aliases = ["/style"];

  public matches(trimmed: string): boolean {
    return trimmed === "/style" || trimmed.startsWith("/style ");
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const value = trimmed.split(/\s+/)[1];
    if (!value) {
      const configured = loadRepresentationStyle() ?? "auto";
      ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [
        ...prev,
        responseThread(
          ctx,
          [
            `Representation style: \`${configured}\``,
            "`auto` uses `hybrid` in attack mode and `off` in coding mode.",
            "Usage: `/style off`, `/style ste80`, or `/style hybrid`."
          ].join("\n")
        )
      ]);
      return true;
    }

    const normalized = value.toLowerCase();
    if (!isStyle(normalized)) {
      ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [
        ...prev,
        responseThread(ctx, "Invalid style. Use `off`, `ste80`, or `hybrid`.")
      ]);
      return true;
    }

    await saveRepresentationStyle(normalized);
    ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
    ctx.setThreads((prev) => [
      ...prev,
      responseThread(
        ctx,
        [
          `Representation style set to \`${normalized}\`.`,
          normalized === "off"
            ? "Human-facing output returns to the default style."
            : normalized === "ste80"
              ? "Human-facing output uses STE-80."
              : "Human-facing output uses STE-80 with task framing."
        ].join("\n")
      )
    ]);
    return true;
  }
}

export const styleCommand = new StyleCommand();
