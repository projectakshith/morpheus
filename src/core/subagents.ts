import path from "node:path";
import type { WorkerRouteOptions } from "../provider/workerRouting";
import { isPathWithin, targetsOverlap } from "./parallelBatch";
import { compileProgramPrompt, programTelemetry, resolveProgram, type ProgramId } from "./programs";
import type { AgentOptions, AgentRunResult, SubagentOptions, SubagentRole, ToolDefinition } from "./types";

export interface SubagentTask {
  role: SubagentRole;
  program?: ProgramId;
  task: string;
  context?: string;
  files?: string[];
  model?: string;
}

export type SubagentRunner = (input: {
  task: SubagentTask;
  model: string;
  maxTotalTokens: number;
  maxSteps: number;
  allowOutsideWorkspace?: boolean;
  onStepStart?: (stepNumber: number) => void;
  onToolCall?: (toolName: string, args: Record<string, unknown>) => void;
  onReasoningDelta?: (delta: string) => void;
}) => Promise<AgentRunResult>;

function formatWorkerToolAction(toolName: string, args: Record<string, unknown>): string {
  const target =
    typeof args.filePath === "string" ? path.basename(args.filePath)
    : typeof args.dirPath === "string" ? (path.basename(args.dirPath) || ".")
    : typeof args.path === "string" ? (path.basename(args.path) || ".")
    : typeof args.pattern === "string" ? args.pattern
    : typeof args.query === "string" ? args.query
    : typeof args.symbol === "string" ? args.symbol
    : typeof args.name === "string" ? args.name
    : "";
  return target ? `${toolName} ${target.slice(0, 36)}` : toolName;
}

export type WorkerModelRouter = (
  task: SubagentTask,
  signal?: AbortSignal,
  options?: WorkerRouteOptions
) => Promise<string | undefined>;

export type OutsidePathApprover = (
  paths: string[],
  reason: string,
  signal?: AbortSignal
) => Promise<boolean>;

const DEFAULT_POLICY: Required<Omit<SubagentOptions, "models">> = {
  enabled: true,
  maxParallel: 3,
  maxTasksPerRun: 8,
  maxTokensPerAgent: 40_000,
  maxTotalTokens: 120_000,
  maxStepsPerAgent: 12,
};
const MAX_RETURN_CHARS = 6000;

function compactResult(text: string): string {
  const compact = text.trim();
  if (compact.length <= MAX_RETURN_CHARS) return compact;
  return `${compact.slice(0, MAX_RETURN_CHARS).trimEnd()}\n[worker result capped; request a focused follow-up for omitted details]`;
}

export function isModelUnavailableError(message?: string): boolean {
  if (!message) return false;
  return /\b(?:model[\s_-]*(?:is\s+)?(?:unavailable|not\s+found|unsupported|offline|invalid)|unknown\s+model|does\s+not\s+exist|404)\b/i.test(
    message
  );
}

export function resolveSubagentOptions(
  options: SubagentOptions = {}
): Required<Omit<SubagentOptions, "models">> & Pick<SubagentOptions, "models"> {
  const bounded = (value: number | undefined, fallback: number, maximum: number) =>
    Number.isSafeInteger(value) && value! > 0 ? Math.min(value!, maximum) : fallback;
  return {
    enabled: options.enabled ?? DEFAULT_POLICY.enabled,
    maxParallel: bounded(options.maxParallel, DEFAULT_POLICY.maxParallel, 4),
    maxTasksPerRun: bounded(options.maxTasksPerRun, DEFAULT_POLICY.maxTasksPerRun, 12),
    maxTokensPerAgent: bounded(options.maxTokensPerAgent, DEFAULT_POLICY.maxTokensPerAgent, 100_000),
    maxTotalTokens: bounded(options.maxTotalTokens, DEFAULT_POLICY.maxTotalTokens, 300_000),
    maxStepsPerAgent: bounded(options.maxStepsPerAgent, DEFAULT_POLICY.maxStepsPerAgent, 20),
    models: options.models,
  };
}

function parseTasks(value: unknown, maxTasks: number, allowModel: boolean): SubagentTask[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxTasks) {
    throw new Error(`tasks must contain 1-${maxTasks} worker tasks`);
  }
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object") throw new Error(`tasks[${index}] must be an object`);
    const task = candidate as Record<string, unknown>;
    if (allowModel && task.model !== undefined && (typeof task.model !== "string" || !task.model.trim() || task.model.length > 200)) {
      throw new Error(`tasks[${index}].model must be a catalog model ID`);
    }
    let programId: ProgramId | undefined;
    if (task.program !== undefined) {
      const resolved = resolveProgram(task.program);
      if (!resolved) {
        throw new Error(`tasks[${index}].program '${String(task.program)}' is not a recognized Matrix program`);
      }
      programId = resolved.id;
    }
    const role = (task.role ?? (programId ? resolveProgram(programId)?.role : undefined)) as SubagentRole | undefined;
    if (role !== "explore" && role !== "review" && role !== "implement") {
      throw new Error(`tasks[${index}].role must be explore, review, or implement (or specify a valid Matrix program)`);
    }
    if (typeof task.task !== "string" || !task.task.trim() || task.task.length > 4000) {
      throw new Error(`tasks[${index}].task must be 1-4000 characters`);
    }
    if (task.context !== undefined && (typeof task.context !== "string" || task.context.length > 12_000)) {
      throw new Error(`tasks[${index}].context must be at most 12000 characters`);
    }
    if (task.files !== undefined && (!Array.isArray(task.files) || task.files.some((f) => typeof f !== "string"))) {
      throw new Error(`tasks[${index}].files must be an array of paths`);
    }
    const files = task.files as string[] | undefined;
    if (role === "implement" && (!files?.length || files.length > 20)) {
      throw new Error(`tasks[${index}] implement role requires 1-20 allowed files`);
    }
    if (role !== "implement" && files?.length) {
      throw new Error(`tasks[${index}].files is only valid for implement tasks`);
    }
    return {
      role,
      program: programId,
      task: task.task.trim(),
      context: typeof task.context === "string" ? task.context : undefined,
      files,
      model: allowModel && typeof task.model === "string" ? task.model.trim() : undefined,
    };
  });
}

export function isReadOnlyDelegation(value: unknown): boolean {
  try {
    // Must accept the largest batch the delegate tool allows (maxBatchSize is
    // min(max(3, maxParallel), maxTasksPerRun), i.e. up to 4 by default).
    return parseTasks(value, 4, true).every(task => task.role !== "implement");
  } catch {
    return false;
  }
}

function findOverlappingImplementTarget(tasks: SubagentTask[], cwd: string): string | null {
  const claimed: string[] = [];
  for (const task of tasks) {
    if (task.role !== "implement" || !task.files) continue;
    const taskTargets: string[] = [];
    for (const file of task.files) {
      const resolved = path.resolve(cwd, file);
      if (claimed.some((existing) => targetsOverlap(existing, resolved))) {
        return file;
      }
      taskTargets.push(resolved);
    }
    claimed.push(...taskTargets);
  }
  return null;
}

function findOutsideWorkspaceFiles(tasks: SubagentTask[], cwd: string): string[] {
  const root = path.resolve(cwd);
  const outside: string[] = [];
  for (const task of tasks) {
    if (task.role !== "implement" || !task.files) continue;
    for (const file of task.files) {
      const resolved = path.resolve(cwd, file);
      if (!isPathWithin(root, resolved) || resolved === root) {
        outside.push(file);
      }
    }
  }
  return outside;
}

async function resolveWorkerModel(
  task: SubagentTask,
  policy: ReturnType<typeof resolveSubagentOptions>,
  parentModel: string,
  routeModel?: WorkerModelRouter,
  signal?: AbortSignal
): Promise<string> {
  if (task.model) {
    const explicit = await routeModel?.(task, signal);
    if (explicit) return explicit;
  }
  const configured = (task.program && policy.models?.[task.program]) || policy.models?.[task.role];
  if (configured) {
    if (!routeModel) return configured;
    const validated = await routeModel(task, signal, { configuredModel: configured });
    if (validated) return validated;
  }
  return (await routeModel?.({ ...task, model: undefined }, signal)) || parentModel;
}

function workerPrompt(task: SubagentTask): string {
  if (task.program) {
    const prog = resolveProgram(task.program);
    if (prog) {
      return compileProgramPrompt(task, prog);
    }
  }
  const roleInstruction = task.role === "explore"
    ? "Research the assigned question. Do not modify files. Return concise findings with file paths and line references."
    : task.role === "review"
      ? "Review only the assigned change or question. Do not modify files. Report concrete defects first, with file paths and line references."
      : `Implement only the assigned task. You may edit only these files: ${task.files!.join(", ")}. Do not commit changes. Report files changed and checks run.`;
  return [
    `Worker role: ${task.role}.`,
    roleInstruction,
    `Task:\n${task.task}`,
    task.context ? `Context supplied by the coordinating agent:\n${task.context}` : "",
    "Return a compact result for the coordinating agent. Do not repeat the task.",
  ].filter(Boolean).join("\n\n");
}

export function createDelegateTasksTool(
  policy: ReturnType<typeof resolveSubagentOptions>,
  parentModel: string,
  runWorker: SubagentRunner,
  getParentBudget: () => number,
  routeModel?: WorkerModelRouter,
  approveOutsidePaths?: OutsidePathApprover,
): ToolDefinition {
  let startedTasks = 0;
  let spentTokens = 0;
  let reservedTokens = 0;

  const maxBatchSize = Math.min(Math.max(3, policy.maxParallel), policy.maxTasksPerRun);

  return {
    name: "delegate_tasks",
    description: `Deploy up to ${maxBatchSize} specialized Matrix worker programs in parallel (or standard role workers). Proactively delegate research, dependency analysis, edge-case review, and scoped edits to these programs rather than serializing all exploration yourself. Programs: 'merovingian' (causality/blast-radius), 'keymaker' (MCP/protocols), 'oracle' (foresight/test design), 'architect' (types/modularity), 'sati' (surgical code edits), 'smith' (adversarial review), 'twins' (comparative scout).`,
    parameters: {
      type: "object",
      properties: {
        tasks: {
          type: "array",
          description: `Independent tasks (1-${maxBatchSize}); total run limit ${policy.maxTasksPerRun}.`,
          items: {
            type: "object",
            properties: {
              program: {
                type: "string",
                description: "Optional Matrix program persona: 'keymaker' (MCP/APIs), 'merovingian' (causality/blast-radius), 'oracle' (foresight/test design), 'architect' (types/modularity), 'sati' (surgical implementer), 'smith' (adversarial review), 'twins' (comparative scout)",
                enum: ["keymaker", "merovingian", "oracle", "architect", "sati", "smith", "twins"],
              },
              role: { type: "string", description: "Worker role (defaults to the program's native role if program is specified)", enum: ["explore", "review", "implement"] },
              task: { type: "string", description: "One self-contained assignment" },
              context: { type: "string", description: "Relevant facts/files/results the coordinator wants this worker to receive" },
              ...(routeModel ? { model: { type: "string", description: "Exact provider model ID if requested by the user. Omit for role-based routing." } } : {}),
              files: {
                type: "array",
                description: "Required for implement; exact files the worker may edit",
                items: { type: "string" },
              },
            },
            required: ["task"],
          },
        },
      },
      required: ["tasks"],
    },
    execute: async (args, toolCwd, signal) => {
      let tasks: SubagentTask[];
      try {
        tasks = parseTasks(args.tasks, maxBatchSize, Boolean(routeModel));
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      let models: string[];
      try {
        models = await Promise.all(
          tasks.map((task) => resolveWorkerModel(task, policy, parentModel, routeModel, signal))
        );
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (signal?.aborted) return "Worker tasks cancelled before start.";

      if (startedTasks + tasks.length > policy.maxTasksPerRun) {
        return `Error: worker task limit reached (${policy.maxTasksPerRun} for this run).`;
      }

      const hasImplement = tasks.some((task) => task.role === "implement");
      const hasNonImplement = tasks.some((task) => task.role !== "implement");
      if (hasImplement && hasNonImplement) {
        return "Error: do not mix implement workers with read-only workers in the same batch so readers cannot race with active edits.";
      }
      if (hasImplement) {
        const overlapping = findOverlappingImplementTarget(tasks, toolCwd || process.cwd());
        if (overlapping) {
          return `Error: parallel implement workers cannot target overlapping file '${overlapping}'.`;
        }
      }

      let allowOutsideWorkspace = false;
      const outsideFiles = findOutsideWorkspaceFiles(tasks, toolCwd || process.cwd());
      if (outsideFiles.length > 0) {
        if (!approveOutsidePaths) {
          return `Error: implement file must be inside the workspace (${outsideFiles.join(", ")}).`;
        }
        const approved = await approveOutsidePaths(
          outsideFiles,
          `Delegated implement worker requests write access outside the active project: ${outsideFiles.join(", ")}`,
          signal
        );
        if (!approved) {
          return `Error: write access outside the workspace was denied for ${outsideFiles.join(", ")}.`;
        }
        allowOutsideWorkspace = true;
      }

      if (signal?.aborted) return "Worker tasks cancelled before start.";

      const availableTokens = Math.max(0, Math.min(policy.maxTotalTokens - spentTokens, getParentBudget()) - reservedTokens);
      if (availableTokens < tasks.length) return "Error: delegated token budget is exhausted.";
      startedTasks += tasks.length;
      const perWorkerBudget = Math.max(1, Math.min(policy.maxTokensPerAgent, Math.floor(availableTokens / tasks.length)));
      reservedTokens += perWorkerBudget * tasks.length;
      const outputs = new Array<string>(tasks.length);
      let nextIndex = 0;
      const workerCount = Math.min(policy.maxParallel, tasks.length);

      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (true) {
          const index = nextIndex++;
          if (index >= tasks.length) return;
          if (signal?.aborted) {
            reservedTokens -= perWorkerBudget;
            outputs[index] = "cancelled";
            continue;
          }
          const task = tasks[index];
          const programContract = task.program ? resolveProgram(task.program) : undefined;
          let model = models[index];
          const roleName = task.role === "explore" ? "Scout" : task.role === "review" ? "Reviewer" : "Builder";
          const workerLabel = programContract
            ? `${programContract.callsign} · ${task.role}`
            : `${roleName} ${index + 1}`;
          const runId = `prog_${Date.now()}_${index}`;
          programTelemetry.recordStart({
            runId,
            programId: task.program ?? task.role,
            role: task.role,
            model,
            task: task.task,
            maxSteps: policy.maxStepsPerAgent,
          });
          const progressCallbacks = {
            onStepStart: (stepNumber: number) => {
              programTelemetry.recordProgress(runId, {
                step: stepNumber,
                maxSteps: policy.maxStepsPerAgent,
                currentAction: `step ${stepNumber}/${policy.maxStepsPerAgent} · thinking…`,
                event: { kind: "step", summary: `step ${stepNumber}/${policy.maxStepsPerAgent}` },
              });
            },
            onToolCall: (toolName: string, callArgs: Record<string, unknown>) => {
              const summary = formatWorkerToolAction(toolName, callArgs);
              programTelemetry.recordProgress(runId, {
                currentAction: summary,
                event: { kind: "tool", summary },
              });
            },
            onReasoningDelta: (delta: string) => {
              programTelemetry.recordProgress(runId, {
                thinkingDelta: delta,
              });
            },
          };

          const assignedTask: SubagentTask = {
            ...task,
            context: [
              task.context,
              toolCwd
                ? `Active working directory: ${toolCwd}. If the requested project is elsewhere, locate its root and pass that absolute path to repository-scoped tools; do not assume this directory is a Git repository.`
                : "",
            ].filter(Boolean).join("\n\n"),
          };
          const compiledPrompt = workerPrompt(assignedTask);

          try {
            let result = await runWorker({
              task: { ...assignedTask, task: compiledPrompt },
              model,
              maxTotalTokens: perWorkerBudget,
              maxSteps: policy.maxStepsPerAgent,
              allowOutsideWorkspace,
              ...progressCallbacks,
            });

            let fallbackNotice = "";
            if ((result.error || result.stopReason === "error") && isModelUnavailableError(result.error) && model !== parentModel) {
              const failedModel = model;
              model = parentModel;
              result = await runWorker({
                task: { ...assignedTask, task: compiledPrompt },
                model,
                maxTotalTokens: perWorkerBudget,
                maxSteps: policy.maxStepsPerAgent,
                allowOutsideWorkspace,
                ...progressCallbacks,
              });
              fallbackNotice = `Note: configured model '${failedModel}' was unavailable; fell back to '${parentModel}'.`;
            }

            const status = result.aborted || result.stopReason === "aborted" ? "cancelled"
              : result.error || result.stopReason === "error" ? "failed"
              : result.stopReason === "completed" ? "completed" : "partial";
            const tokens = result.usage.totalTokens;
            spentTokens += result.usage.reported === false || !Number.isSafeInteger(tokens) || tokens < 0
              ? (status === "failed" ? 0 : perWorkerBudget)
              : tokens;
            programTelemetry.recordFinish(runId, {
              tokensUsed: result.usage.totalTokens,
              status: status === "completed" ? "completed" : "failed",
              outputPreview: result.text,
              error: result.error,
            });
            const details = [
              `### ${workerLabel} · ${model}`,
              `Assigned: ${task.task}`,
              `Status: ${status}`,
              fallbackNotice,
              result.error ? `error: ${result.error}` : compactResult(result.text) || "(no result)",
              `usage: ${result.usage.totalTokens} tokens${result.usage.reported === false ? " (provider count unavailable)" : ""}`,
              result.stopReason && result.stopReason !== "completed" ? `stopped: ${result.stopReason}` : "",
            ].filter(Boolean);
            outputs[index] = details.join("\n");
          } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            if (isModelUnavailableError(errMsg) && model !== parentModel) {
              const failedModel = model;
              try {
                model = parentModel;
                const retryResult = await runWorker({
                  task: { ...assignedTask, task: compiledPrompt },
                  model,
                  maxTotalTokens: perWorkerBudget,
                  maxSteps: policy.maxStepsPerAgent,
                  allowOutsideWorkspace,
                  ...progressCallbacks,
                });
                const status = retryResult.aborted || retryResult.stopReason === "aborted" ? "cancelled"
                  : retryResult.error || retryResult.stopReason === "error" ? "failed"
                  : retryResult.stopReason === "completed" ? "completed" : "partial";
                const tokens = retryResult.usage.totalTokens;
                spentTokens += retryResult.usage.reported === false || !Number.isSafeInteger(tokens) || tokens < 0
                  ? (status === "failed" ? 0 : perWorkerBudget)
                  : tokens;
                programTelemetry.recordFinish(runId, {
                  tokensUsed: retryResult.usage.totalTokens,
                  status: status === "completed" ? "completed" : "failed",
                  outputPreview: retryResult.text,
                  error: retryResult.error,
                });
                outputs[index] = [
                  `### ${workerLabel} · ${model}`,
                  `Assigned: ${task.task}`,
                  `Status: ${status}`,
                  `Note: configured model '${failedModel}' was unavailable; fell back to '${parentModel}'.`,
                  retryResult.error ? `error: ${retryResult.error}` : compactResult(retryResult.text) || "(no result)",
                  `usage: ${retryResult.usage.totalTokens} tokens${retryResult.usage.reported === false ? " (provider count unavailable)" : ""}`,
                  retryResult.stopReason && retryResult.stopReason !== "completed" ? `stopped: ${retryResult.stopReason}` : "",
                ].filter(Boolean).join("\n");
                continue;
              } catch {
                // Fall through to failure output below
              }
            }
            programTelemetry.recordFinish(runId, {
              status: "failed",
              error: errMsg,
            });
            outputs[index] = `### ${workerLabel} · ${model}\nAssigned: ${task.task}\nStatus: failed\nerror: ${errMsg}`;
          } finally {
            reservedTokens -= perWorkerBudget;
          }
        }
      }));
      return outputs.map((output, index) => `## Assignment ${index + 1}\n${output}`).join("\n\n");
    },
  };
}

export function createSubagentRunnerOptions(input: {
  parent: AgentOptions;
  cwd: string;
  task: SubagentTask;
  model: string;
  maxTotalTokens: number;
  maxSteps: number;
  allowOutsideWorkspace?: boolean;
  onStepStart?: (stepNumber: number) => void;
  onToolCall?: (toolName: string, args: Record<string, unknown>) => void;
  onReasoningDelta?: (delta: string) => void;
}): { prompt: string; options: AgentOptions } {
  const allowedWritePaths = input.task.role === "implement"
    ? input.task.files!.map((file) => {
      const absolute = path.resolve(input.cwd, file);
      const relative = path.relative(input.cwd, absolute);
      if (
        !input.allowOutsideWorkspace &&
        (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
      ) {
        throw new Error(`implement file must be inside the workspace: ${file}`);
      }
      return input.allowOutsideWorkspace ? absolute : relative;
    })
    : [];
  return {
    prompt: input.task.task,
    options: {
      cwd: input.cwd,
      model: input.model,
      apiKey: input.parent.apiKey,
      baseURL: input.parent.baseURL,
      isLocal: input.parent.isLocal,
      sessionId: input.parent.sessionId,
      maxTotalTokens: input.maxTotalTokens,
      maxSteps: input.maxSteps,
      abortSignal: input.parent.abortSignal,
      disableSubagents: true,
      toolAccess: input.task.role === "implement" ? "scopedWrite" : "readOnly",
      allowedWritePaths,
      permissionMode: input.allowOutsideWorkspace ? "fullAccess" : input.parent.permissionMode,
      ...(input.onStepStart ? { onStepStart: input.onStepStart } : {}),
      ...(input.onToolCall ? { onToolCall: (name, args) => input.onToolCall!(name, args) } : {}),
      ...(input.onReasoningDelta ? { onReasoningDelta: input.onReasoningDelta } : {}),
      ...(input.parent.security ? { security: input.parent.security } : {}),
    },
  };
}
