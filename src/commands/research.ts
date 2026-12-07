import { randomUUID } from "node:crypto";
import type { CommandHandler } from "./types";
import type { Thread } from "../core/thread";
import type { buildResearchReport } from "../research/report";

export const researchCommand: CommandHandler = {
  name: "research",
  description: "Research a question using public sources",
  aliases: ["/research"],
  matches: text => /^\/research(?:\s|$)/i.test(text),
  async execute(text, ctx) {
    const question = text.replace(/^\/research\s*/i, "").trim();
    const thread: Thread = {
      id: randomUUID(), index: ctx.threadsCount + 1, prompt: text,
      response: question ? `Researching with ${ctx.currentModel}…` : "Use `/research <question>` to research public sources.",
      status: question ? "running" : "completed", isExpanded: false,
      steps: [], stepCount: 0, startTime: Date.now(),
    };
    ctx.setPromptHistory(history => [...history, text]);
    ctx.setThreads(threads => [...threads, thread]);
    if (!question) return true;
    const finish = (response: string, status: Thread["status"]) => {
      ctx.setThreads(threads => threads.map(item => item.id === thread.id ? { ...item, response, status } : item));
    };
    try {
      const { runResearchCLI } = await import("../research/cli");
      let output = "";
      const code = await runResearchCLI([
        "--model", ctx.currentModel,
        ...(ctx.baseURL ? ["--base-url", ctx.baseURL] : []),
        "--", "start", question,
      ], {
        write: value => { output = value; },
        progress: message => finish(message, "running"),
      });
      const { jobId, report } = JSON.parse(output) as { jobId: string; report: ReturnType<typeof buildResearchReport> };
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
        `Saved report: \`morpheus research export ${jobId}\``,
      ].join("\n\n"), code === 0 ? "completed" : code === 130 ? "aborted" : "error");
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error), "error");
    }
    return true;
  },
};
