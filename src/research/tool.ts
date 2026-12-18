import os from "node:os";
import path from "node:path";
import type { ToolDefinition } from "../core/types";
import type { Operator } from "../provider/operator";
import { parseResearchDepth, researchDepths } from "./depth";
import { ResearchJobStore } from "./jobStore";
import { createResearchSynthesizer } from "./modelSynthesis";
import { createPublicWebResearchAdapters } from "./publicWeb";
import { runResearchJob } from "./runJob";
import { researchActivityName } from "./activity";
import { randomUUID } from "node:crypto";
import type { AgentOptions } from "../core/types";

export function createResearchTool(
  operator: Operator,
  maxOutputTokens: () => number,
  activity: Pick<AgentOptions, "onToolCall" | "onToolResult">,
): ToolDefinition {
  let started = false;
  return {
    name: "research_public_web",
    description: "Run a dedicated, cited research job when the user asks for online research, comparisons backed by external sources, or a report. Use quick for narrow checks, standard for comparisons, and deep for explicitly extensive research. Pass a standalone question including source and coverage requirements.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "Research question and source requirements" },
        depth: { type: "string", enum: ["quick", "standard", "deep"], description: "Research depth" },
      },
      required: ["question"],
    },
    async execute(args, _cwd, signal) {
      if (started) throw new Error("This turn already started a research job");
      if (typeof args.question !== "string" || !args.question.trim()) throw new Error("A research question is required");
      const depth = parseResearchDepth(args.depth);
      const maxTokens = Math.min(2_048, Math.floor(maxOutputTokens() / researchDepths[depth].maxRounds));
      if (maxTokens < 256) throw new Error("Insufficient remaining generation budget for research");
      started = true;
      const jobs = new ResearchJobStore(path.join(os.homedir(), ".morpheus", "research"));
      const job = await jobs.create({ goal: args.question.trim(), workspaceId: "public-web" });
      let stage: { id: string; name: string; message: string } | undefined;
      const settle = () => {
        if (stage) activity.onToolResult?.(stage.name, { output: stage.message }, stage.id);
      };
      const result = await runResearchJob(jobs, job.id, {
        limits: researchDepths[depth],
        onProgress: message => {
          settle();
          stage = { id: randomUUID(), name: researchActivityName(message), message };
          activity.onToolCall?.(stage.name, { stage: message }, stage.id);
        },
        signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]),
        adapters: {
          ...createPublicWebResearchAdapters(),
          synthesize: createResearchSynthesizer(operator, {
            maxInputBytes: Math.min(64_000, operator.getContextSafetyLimit()),
            maxTokens,
          }),
        },
      }).finally(settle);
      const { report } = result;
      return JSON.stringify({
        jobId: job.id, status: result.status, stopReason: report.stopReason,
        claims: report.claims.filter(claim => claim.citations.some(citation => citation.status === "verified_quote"))
          .map(claim => ({
            text: claim.text,
            sources: [...new Set(claim.citations.flatMap(citation => citation.status === "verified_quote"
              ? report.sources.filter(source => source.id === citation.span.sourceId).map(source => source.url)
              : []))],
          })),
        openQuestions: report.openQuestions, failures: result.failures,
      });
    },
  };
}
