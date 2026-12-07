import { randomUUID } from "node:crypto";
import type { CommandHandler } from "./types";
import type { Thread } from "../core/thread";
import type { buildResearchReport } from "../research/report";
import { researchActivityName } from "../research/activity";

const slash = /^\/research(?:\s|$)/i;
const deepen = /^(?:do (?:more |extensive )?research|research (?:this|that)(?: more deeply)?|go deeper(?: on (?:this|that))?)[.!]?$/i;
const stripCommand = (input: string) => input.replace(/^\/research\s*(?:(?:quick|standard|deep)\s+)?/i, "").trim();

export function createResearchCommand(loadResearch: () => Promise<typeof import("../research/cli")["runResearchCLI"]> =
  async () => (await import("../research/cli")).runResearchCLI): CommandHandler {
  return {
    name: "research",
    description: "Research a question using public sources",
    aliases: ["/research"],
    matches: text => slash.test(text) || deepen.test(text),
    async execute(text, ctx) {
      const followsResearch = !slash.test(text);
      const previous = ctx.recentResearchPrompt ?? "";
      if (followsResearch && (!slash.test(previous) || !stripCommand(previous))) return false;
      const input = followsResearch ? `deep ${stripCommand(previous)}` : text.replace(/^\/research\s*/i, "").trim();
      const preset = /^(quick|standard|deep)\s+(.+)$/s.exec(input);
      const question = preset?.[2] ?? input;
      const thread: Thread = {
        id: randomUUID(), index: ctx.threadsCount + 1, prompt: text,
        response: question ? `Researching with ${ctx.currentModel}…` : "Use `/research [quick|standard|deep] <question>` to research public sources.",
        status: question ? "running" : "completed", isExpanded: false,
        steps: [], stepCount: 0, startTime: Date.now(),
      };
      ctx.setPromptHistory(history => [...history, text]);
      ctx.setThreads(threads => [...threads, thread]);
      if (!question) return true;
      ctx.setHistory?.(history => [...history, { role: "user", content: question }]);
      const finish = (response: string, status: Thread["status"]) => {
        ctx.setThreads(threads => threads.map(item => item.id === thread.id ? {
          ...item, response, status,
          steps: item.steps.map(step => step.isRunning ? { ...step, isRunning: false, durationMs: Date.now() - (step.startTime ?? Date.now()) } : step),
        } : item));
        if (status !== "running") ctx.setHistory?.(history => [...history, { role: "assistant", content: response.slice(0, 12_000) }]);
      };
      try {
        const runResearchCLI = await loadResearch();
        let output = "";
        const updates: string[] = [];
        const code = await runResearchCLI([
          "--model", ctx.currentModel,
          ...(preset ? ["--depth", preset[1]] : []),
          ...(ctx.baseURL ? ["--base-url", ctx.baseURL] : []),
          "--", "start", question,
        ], {
          write: value => { output = value; },
          progress: message => {
            updates.push(message);
            const now = Date.now();
            const id = randomUUID();
            ctx.setThreads(threads => threads.map(item => item.id === thread.id ? {
              ...item,
              response: updates.slice(-8).join("\n"),
              stepCount: item.stepCount + 1,
              steps: [
                ...item.steps.map(step => step.isRunning ? { ...step, isRunning: false, durationMs: now - (step.startTime ?? now) } : step),
                { id, type: "tool", name: researchActivityName(message), args: { stage: message }, outputSummary: message, startTime: now, isRunning: true },
              ],
            } : item));
          },
        });
        const { jobId, report, failures } = JSON.parse(output) as {
          jobId: string;
          report: ReturnType<typeof buildResearchReport>;
          failures: Array<{ stage: string; message: string }>;
        };
        const findings = report.claims.flatMap(claim => {
          const citations = claim.citations.flatMap(citation => {
            if (citation.status !== "verified_quote") return [];
            const source = report.sources.find(item => item.id === citation.span.sourceId);
            return source ? [source.url] : [];
          });
          return citations.length ? [`- ${claim.text} (${[...new Set(citations)].join(", ")})`] : [];
        });
        finish([
          ...(code === 0 ? [] : [`Partial research report (${report.stopReason}).`]),
          ...(findings.length ? findings : ["No findings with a verified quote."]),
          ...report.openQuestions.map(item => `- Open question: ${item}`),
          ...[...new Set(failures.map(failure => `${failure.stage}: ${failure.message}`))].map(message => `- ${message}`),
          `Saved report: \`morpheus research export ${jobId}\``,
        ].join("\n\n"), code === 0 ? "completed" : code === 130 ? "aborted" : "error");
      } catch (error) {
        finish(error instanceof Error ? error.message : String(error), "error");
      }
      return true;
    },
  };
}

export const researchCommand = createResearchCommand();
