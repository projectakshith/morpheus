import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ResearchJobStore } from "./jobStore";
import { runResearchJob } from "./runJob";
import type { ResearchAdapters } from "./runner";
import { parseResearchDepth, researchDepths } from "./depth";

const help = `Usage: morpheus research "<question>" [--depth quick|standard|deep] [--model <id>] [--base-url <url>] [--local]
       morpheus research resume <id> [--model <id>] [--base-url <url>] [--local]
       morpheus research status <id>
       morpheus research export <id>

Writes JSON to stdout and progress to stderr. Press Ctrl+C to stop a foreground run.`;

export interface ResearchCLIOptions {
  jobs?: ResearchJobStore;
  adapters?: ResearchAdapters;
  write?: (value: string) => void;
  progress?: (value: string) => void;
}

export async function runResearchCLI(argv: string[], options: ResearchCLIOptions = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      help: { type: "boolean", short: "h" },
      model: { type: "string" },
      depth: { type: "string" },
      "base-url": { type: "string" },
      local: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const write = options.write ?? console.log;
  const progress = options.progress ?? console.error;
  if (values.help || positionals.length === 0) {
    write(help);
    return 0;
  }

  const jobs = options.jobs ?? new ResearchJobStore(path.join(os.homedir(), ".morpheus", "research"));
  const [action, id] = positionals;
  if (["status", "export", "resume"].includes(action) && positionals.length !== 2) {
    throw new Error(`Expected exactly one job ID for research ${action}`);
  }
  if (action === "status" || action === "export") {
    const job = await jobs.load(id);
    const { operations, ...summary } = job;
    if (action === "status") {
      write(JSON.stringify({ ...summary, operationCount: operations.length }, null, 2));
    } else {
      const report = [...operations].reverse().find(operation => operation.kind === "validate" && operation.status === "completed")?.result;
      if (!report) throw new Error("This job has no saved report");
      write(JSON.stringify({ job: summary, report }, null, 2));
    }
    return 0;
  }

  const question = (action === "start" ? positionals.slice(1) : positionals).join(" ").trim();
  const depth = parseResearchDepth(values.depth);
  const adapters = options.adapters ?? await loadAdapters(values);
  const jobId = action === "resume" ? id : (await jobs.create({ goal: question, workspaceId: "public-web" })).id;
  progress(`Research job ${jobId}`);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const result = await runResearchJob(jobs, jobId, {
      adapters,
      limits: researchDepths[depth],
      onProgress: progress,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]),
    });
    write(JSON.stringify({ jobId, status: result.status, report: result.report, failures: result.failures }, null, 2));
    return controller.signal.aborted ? 130 : result.status === "complete" ? 0 : 2;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

async function loadAdapters(values: { model?: string; "base-url"?: string; local?: boolean }): Promise<ResearchAdapters> {
  const [{ loadEnv, resolveEndpoint }, { Operator }, { createPublicWebResearchAdapters }, { createResearchSynthesizer }] = await Promise.all([
    import("../runtime"), import("../provider/operator"), import("./publicWeb"), import("./modelSynthesis"),
  ]);
  loadEnv();
  const endpoint = resolveEndpoint({ model: values.model, baseURL: values["base-url"], isLocal: values.local });
  const operator = new Operator({ ...endpoint, isLocal: values.local, maxRetries: 1 });
  await operator.resolveModelContext();
  return {
    ...createPublicWebResearchAdapters(),
    synthesize: createResearchSynthesizer(operator, {
      maxInputBytes: Math.min(96_000, operator.getContextSafetyLimit()),
      maxTokens: Math.min(4_096, operator.getCompletionTokenLimit()),
    }),
  };
}
