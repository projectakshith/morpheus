import type { ToolDefinition } from "../core/types";
import { validateQuestions, validateAnswers, type QuestionSpec } from "../core/questions";

/** Interactive, reusable structured question bridge; never fabricates an operator answer. */
export function createAskQuestionsTool(request?: (questions: QuestionSpec[], signal?: AbortSignal) => Promise<Record<string, string>>): ToolDefinition {
  return {
    name: "ask_questions",
    description: "Ask the operator 1–8 structured questions in the interactive UI. Each question has an id, title, optional description, up to 8 labelled options and optional free-text entry. Waits for their selection and returns their answers. Use when an actual operator decision is needed, in any mode; do not invent answers.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array", description: "Questions in order, each with id, title, optional description, options [{label,value}], allowCustom, defaultValue.",
          items: { type: "object", properties: {
            id: { type: "string" }, title: { type: "string" }, description: { type: "string" },
            options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } }, required: ["label", "value"] } },
            allowCustom: { type: "boolean" }, defaultValue: { type: "string" },
          }, required: ["id", "title"] },
        },
      }, required: ["questions"],
    },
    execute: async (args, _cwd, signal) => {
      try {
        const questions = validateQuestions(args.questions);
        if (!request) return "Error: interactive question UI is unavailable in this session. Ask the operator in text instead.";
        if (signal?.aborted) return "Error: question flow cancelled.";
        const answers = await request(questions, signal);
        return { output: JSON.stringify({ answers: validateAnswers(questions, answers) }) };
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}
