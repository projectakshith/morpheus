import type { CommandHandler, CommandContext } from "./types";

export class ThinkingCommand implements CommandHandler {
  public readonly name = "thinking";
  public readonly description = "View full reasoning for the latest turn";
  public readonly aliases = ["/thinking", "/reasoning"];

  public matches(trimmed: string): boolean {
    return trimmed === "/thinking" || trimmed === "/reasoning";
  }

  public async execute(_trimmed: string, ctx: CommandContext): Promise<boolean> {
    ctx.openModal?.("thinking");
    return true;
  }
}

export const thinkingCommand = new ThinkingCommand();
