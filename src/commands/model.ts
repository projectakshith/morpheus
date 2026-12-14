import type { CommandHandler, CommandContext } from "./types";
import type { Thread } from "../core/thread";
import { savePreferredModel, savePreferredReasoningEffort } from "../core/userSettings";

export class ModelCommand implements CommandHandler {
  public readonly name = "model";
  public readonly description = "Switch active model or open interactive model selector";
  public readonly aliases = ["/model", "/models"];

  public matches(trimmed: string): boolean {
    return trimmed === "/model" || trimmed === "/models" || trimmed.startsWith("/model ");
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const parts = trimmed.split(/\s+/);
    if (parts.length > 1 && parts[1]) {
      let targetModel = parts[1];
      let targetEffort = parts[2]?.toLowerCase();
      if (!targetEffort && targetModel.includes(":")) {
        const colon = targetModel.indexOf(":");
        const suffix = targetModel.slice(colon + 1).toLowerCase();
        if (["low", "medium", "high", "xhigh", "max", "ultra"].includes(suffix)) {
          targetEffort = suffix;
          targetModel = targetModel.slice(0, colon);
        }
      }
      ctx.setCurrentModel(targetModel);
      void savePreferredModel(targetModel).catch(() => {});
      if (targetEffort && ctx.setCurrentEffort) {
        ctx.setCurrentEffort(targetEffort);
        void savePreferredReasoningEffort(targetEffort).catch(() => {});
      }
      const effortSuffix = targetEffort ? ` (effort: \`${targetEffort}\`)` : "";
      const switchThread: Thread = {
        id: `thread_${Date.now()}`,
        index: ctx.threadsCount + 1,
        prompt: ctx.taskText,
        response: `Switched active model to: \`${targetModel}\`${effortSuffix}\nAll future turns will route through Neo using this model.`,
        isStreaming: false,
        steps: [],
        isExpanded: false,
        status: "completed",
        stepCount: 0,
        startTime: Date.now(),
        durationMs: 0,
      };
      ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [...prev, switchThread]);
      return true;
    }

    /* Open interactive UI model selector */
    ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
    ctx.setIsModelSelectorOpen(true);
    return true;
  }
}

export const modelCommand = new ModelCommand();
