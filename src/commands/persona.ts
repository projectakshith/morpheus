/*
 * PersonaCommand: set the agent's voice mode (off, edge, vulgar).
 * Persona changes tone and disagreement posture only; it never changes tool
 * permissions, verification requirements, or the safety rules.
 */

import type { CommandHandler, CommandContext } from "./types";
import type { Thread } from "../core/thread";
import {
  PERSONA_MODES,
  PERSONA_VOICES,
  isPersonaMode,
  isPersonaVoice,
  type PersonaMode,
  type PersonaVoice,
} from "../core/persona";
import { loadPersonaMode, loadPersonaVoice, savePersonaMode, savePersonaVoice } from "../core/userSettings";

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
    durationMs: 0,
  };
}

export class PersonaCommand implements CommandHandler {
  public readonly name = "persona";
  public readonly description = "Set agent persona: off, edge, or vulgar";
  public readonly aliases = ["/persona", "/voice", "/attitude"];

  public matches(trimmed: string): boolean {
    const lower = trimmed.toLowerCase();
    return this.aliases.some((alias) => lower === alias || lower.startsWith(`${alias} `));
  }

  public async execute(trimmed: string, ctx: CommandContext): Promise<boolean> {
    const args = trimmed.split(/\s+/).slice(1).map((a) => a.toLowerCase()).filter(Boolean);
    const say = (response: string) => {
      ctx.setPromptHistory((prev) => [...prev, ctx.taskText]);
      ctx.setThreads((prev) => [...prev, responseThread(ctx, response)]);
    };

    if (!args.length) {
      const mode = loadPersonaMode() ?? "vulgar";
      const voice = loadPersonaVoice() ?? "based";
      say(
        [
          `Persona: \`${mode}\`, voice: \`${voice}\` (built-in default; nothing to enable)`,
          "`vulgar` is the default: profanity and open scolding. `edge` is blunt without profanity. `off` is neutral.",
          "Voice `based` is the default: lowercase, light slang, no cringe. `plain` is normal casing.",
          "Persona changes tone only. It never relaxes verification, safety, or honesty.",
          "Dial it down: `/persona edge`, `/persona off`, `/persona plain`.",
        ].join("\n")
      );
      return true;
    }

    /* Each token may set either axis, in any order, so '/persona based vulgar' and
     * '/persona vulgar based' both work. */
    let mode: PersonaMode | undefined;
    let voice: PersonaVoice | undefined;
    for (const arg of args) {
      if (isPersonaMode(arg)) mode = arg;
      else if (isPersonaVoice(arg)) voice = arg;
      else {
        say(
          `Unknown persona token \`${arg}\`. Modes: ${PERSONA_MODES.map((m) => `\`${m}\``).join(", ")}. Voices: ${PERSONA_VOICES.map((v) => `\`${v}\``).join(", ")}.`
        );
        return true;
      }
    }

    if (mode) await savePersonaMode(mode);
    if (voice) await savePersonaVoice(voice);

    const finalMode = mode ?? loadPersonaMode() ?? "off";
    const finalVoice = voice ?? loadPersonaVoice() ?? "plain";
    say(
      [
        `Persona set to \`${finalMode}\`, voice \`${finalVoice}\`.`,
        finalVoice === "based"
          ? "Prose is now lowercase with light slang. Code, paths, and commands keep their exact casing."
          : "Prose returns to normal casing.",
        finalMode === "off"
          ? "Manner stays neutral."
          : finalMode === "edge"
            ? "Expect blunt disagreement with a reason attached. No profanity."
            : "Expect profanity and open scolding when the work earns it. The correction still comes with it.",
        "Applies on the next turn; the system prompt is rebuilt each run.",
      ].join("\n")
    );
    return true;
  }
}

export const personaCommand = new PersonaCommand();
