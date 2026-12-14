import fs from "node:fs/promises";
import path from "node:path";
import type { ToolCallGuard } from "./callGuard";
import { permissionReason } from "./permissions";
import type { ChatMessage, PermissionMode, ToolDefinition } from "./types";

export const MAX_PARALLEL_CALLS = 4;

const PARALLEL_READ_TOOLS = new Set(["read_file", "list_dir", "grep_code", "outline_code"]);

export type ParallelKind = "read" | "write";

export function isPathWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function targetsOverlap(a: string, b: string): boolean {
  return isPathWithin(a, b) || isPathWithin(b, a);
}

/**
 * Resolves a write target path to a canonical path inside `cwd` for overlap checking.
 * Unlike `fs.realpath` on the target alone, this walks up to the nearest existing
 * ancestor so parallel writes to distinct *new* files can still run concurrently
 * while rejecting paths outside `cwd` or traversing symlinks out of the workspace.
 */
export async function resolveParallelWriteTarget(cwd: string, filePath: unknown): Promise<string | null> {
  if (typeof filePath !== "string" || !filePath.trim()) return null;
  const projectRoot = await fs.realpath(cwd).catch(() => null);
  if (!projectRoot) return null;

  const resolvedTarget = path.resolve(cwd, filePath);
  if (!isPathWithin(path.resolve(cwd), resolvedTarget)) return null;

  let existing = resolvedTarget;
  const trailing: string[] = [];
  while (true) {
    try {
      const canonical = await fs.realpath(existing);
      if (!isPathWithin(projectRoot, canonical)) return null;
      return trailing.length > 0
        ? path.join(canonical, ...trailing.reverse())
        : canonical;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      const parent = path.dirname(existing);
      if (parent === existing) return null;
      trailing.push(path.basename(existing));
      existing = parent;
    }
  }
}

export function parallelKind(
  name: string,
  args: Record<string, unknown>,
  tools: Record<string, ToolDefinition>
): ParallelKind | null {
  if (PARALLEL_READ_TOOLS.has(name) || name === "uplink_search" || tools[name]?.parallelSafe === true) {
    return "read";
  }
  if (name === "http_request" && ["GET", "HEAD"].includes(String(args.method ?? "GET").toUpperCase())) {
    return "read";
  }
  if (name === "write_file" || name === "edit_file") {
    return "write";
  }
  return null;
}

export interface ParallelToolCall {
  id: string;
  function: {
    name: string;
    arguments: string;
  };
}

export interface ParallelBatchContext<TResult> {
  toolCalls: ParallelToolCall[];
  tools: Record<string, ToolDefinition>;
  cwd: string;
  stepCount: number;
  compactedMessages: ChatMessage[];
  callGuard: ToolCallGuard;
  permissionMode?: PermissionMode;
  unrestricted: boolean;
  readOutputBytes: number;
  abortSignal?: AbortSignal;
  loopStopReason?: string;
  parseArguments: (raw: string) => Record<string, unknown>;
  invalidArguments: (tool: ToolDefinition, args: Record<string, unknown>) => string[];
  setReadBudgetBytes: (bytes: number) => void;
  executeTool: (tool: ToolDefinition, args: Record<string, unknown>, callId: string) => Promise<TResult>;
  onCallStarted: (name: string, args: Record<string, unknown>, callId: string) => Promise<void> | void;
  parallelResults: Map<string, Promise<TResult>>;
  parallelStartedCallIds: Set<string>;
  parallelDurations: Map<string, number>;
}

/**
 * Starts a contiguous batch of independent read or non-overlapping write tool calls.
 * Individual calls that fail validation, hit `ToolCallGuard`, require permission, or
 * overlap an earlier write target are excluded from the concurrent batch so they run
 * through the standard sequential path—without aborting the rest of the batch.
 */
export async function startParallelBatch<TResult>(
  start: number,
  ctx: ParallelBatchContext<TResult>
): Promise<void> {
  if (ctx.loopStopReason || ctx.abortSignal?.aborted || ctx.parallelStartedCallIds.has(ctx.toolCalls[start].id)) {
    return;
  }

  let firstArgs: Record<string, unknown>;
  try {
    firstArgs = ctx.parseArguments(ctx.toolCalls[start].function.arguments);
  } catch {
    return;
  }

  const kind = parallelKind(ctx.toolCalls[start].function.name, firstArgs, ctx.tools);
  if (!kind) return;

  let end = start + 1;
  while (end < ctx.toolCalls.length && end - start < MAX_PARALLEL_CALLS) {
    let args: Record<string, unknown>;
    try {
      args = ctx.parseArguments(ctx.toolCalls[end].function.arguments);
    } catch {
      break;
    }
    if (parallelKind(ctx.toolCalls[end].function.name, args, ctx.tools) !== kind) break;
    end++;
  }

  const slice = ctx.toolCalls.slice(start, end);
  if (slice.length < 2) return;

  const prepared: { call: ParallelToolCall; name: string; args: Record<string, unknown>; tool: ToolDefinition }[] = [];
  const batchKeys = new Set<string>();
  const writeTargets: string[] = [];

  for (const call of slice) {
    let args: Record<string, unknown>;
    try {
      args = ctx.parseArguments(call.function.arguments);
    } catch {
      continue;
    }

    const name = call.function.name;
    const tool = ctx.tools[name];
    const key = `${name}:${JSON.stringify(args)}`;

    if (
      !tool ||
      ctx.invalidArguments(tool, args).length > 0 ||
      batchKeys.has(key) ||
      ctx.callGuard.check(name, args, ctx.stepCount, ctx.compactedMessages).skip
    ) {
      continue;
    }

    if (
      ctx.permissionMode !== "fullAccess" &&
      await permissionReason(name, args, ctx.cwd, { unrestrictedEngagement: ctx.unrestricted })
    ) {
      continue;
    }

    if (kind === "write") {
      const writeTarget = await resolveParallelWriteTarget(ctx.cwd, args.filePath);
      if (!writeTarget || writeTargets.some((target) => targetsOverlap(target, writeTarget))) {
        continue;
      }
      writeTargets.push(writeTarget);
    }

    batchKeys.add(key);
    prepared.push({ call, name, args, tool });
  }

  if (prepared.length < 2) return;

  if (kind === "read") {
    ctx.setReadBudgetBytes(Math.max(1024, Math.floor(ctx.readOutputBytes / prepared.length)));
  }

  for (const item of prepared) {
    const startedAt = Date.now();
    ctx.parallelResults.set(
      item.call.id,
      ctx.executeTool(item.tool, item.args, item.call.id).then((result) => {
        ctx.parallelDurations.set(item.call.id, Date.now() - startedAt);
        return result;
      })
    );
  }

  for (const item of prepared) {
    ctx.parallelStartedCallIds.add(item.call.id);
    await ctx.onCallStarted(item.name, item.args, item.call.id);
  }

  /* Each read tool captures this budget synchronously when execution starts. */
  ctx.setReadBudgetBytes(Math.max(1024, ctx.readOutputBytes));
}
