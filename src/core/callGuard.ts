import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type { ChatMessage } from "./types";

const READ_ONLY_TOOLS = new Set([
  "read_file",
  "list_dir",
  "grep_code",
  "outline_code",
  "record_finding",
  "load_skill",
  "load_tools",
]);

const SINGLE_FILE_WRITERS = new Set(["edit_file", "write_file"]);

const READ_DEFAULT_LIMIT = 160;
const READ_MAX_LIMIT = 800;

interface CachedCall {
  toolCallId: string;
  step: number;
  output: string;
}

interface CachedRead extends CachedCall {
  resolvedPath: string;
  revision?: string;
  consecutiveSkips: number;
  lastSkipStep?: number;
}

export type GuardVerdict =
  | { skip: false; repeat: boolean }
  | { skip: true; repeat: true; notice: string };

export function isVerificationCommand(command: string): boolean {
  return /(?:^|[;&|]\s*)(?:npm\s+(?:run\s+)?(?:test|check|typecheck|lint)|pnpm\s+(?:run\s+)?(?:test|check|typecheck|lint)|yarn\s+(?:run\s+)?(?:test|check|typecheck|lint)|bun\s+(?:run\s+)?(?:test|check|typecheck|lint)|npx\s+(?:vitest|jest|playwright|eslint|tsc)|node\s+(?:--test|--experimental-test)|(?:pytest|vitest|jest|playwright|cargo\s+test|go\s+test|dotnet\s+test|swift\s+test)(?:\s|$))/i.test(command);
}

function toInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

/* Skips a call only if nothing that could change its result ran since, and the earlier result is still visible in the context the model was sent. */
export class ToolCallGuard {
  private reads = new Map<string, CachedRead>();
  private lastBash: { command: string; call: CachedCall } | null = null;
  private lastVerification: { command: string; call: CachedCall } | null = null;
  private seenSinceChange = new Set<string>();

  constructor(private readonly cwd: string, private readonly verifyReadRevision = false) {}

  check(
    toolName: string,
    args: Record<string, unknown>,
    step: number,
    visibleMessages: ChatMessage[]
  ): GuardVerdict {
    const key = this.callKey(toolName, args);
    const repeated = this.seenSinceChange.has(key);
    if (toolName === "read_file") {
      const readKey = this.readKey(args);
      const cached = readKey ? this.reads.get(readKey) : undefined;
      if (cached && step - cached.step <= 2 && cached.consecutiveSkips < 2 && this.isVisible(cached, step, visibleMessages) &&
          (!this.verifyReadRevision || this.isCurrentRead(cached))) {
        if (cached.lastSkipStep !== step) {
          cached.consecutiveSkips++;
          cached.lastSkipStep = step;
        }
        return { skip: true, repeat: true, notice: "[This file was already read and has not changed; the earlier result is still visible.]" };
      }
    }
    if (toolName === "bash") {
      const command = String(args.command ?? "").trim();
      if (this.lastBash?.command === command && this.isVisible(this.lastBash.call, step, visibleMessages)) {
        return { skip: true, repeat: true, notice: "[This command already ran without intervening workspace changes.]" };
      }
      if (isVerificationCommand(command) && this.lastVerification?.command === command &&
          this.isVisible(this.lastVerification.call, step, visibleMessages)) {
        return { skip: true, repeat: true, notice: "[This verification already ran and remains visible; change the workspace or choose a new verification.]" };
      }
    }
    return { skip: false, repeat: repeated };
  }

  record(
    toolName: string,
    args: Record<string, unknown>,
    step: number,
    toolCallId: string,
    output: string,
    isError: boolean,
    revision?: string,
  ): void {
    if (READ_ONLY_TOOLS.has(toolName)) {
      const key = toolName === "read_file" ? this.readKey(args) : null;
      if (key && !isError) {
        this.reads.set(key, { toolCallId, step, output, resolvedPath: this.resolve(args.filePath as string), revision, consecutiveSkips: 0 });
      }
      this.seenSinceChange.add(this.callKey(toolName, args));
      return;
    }

    this.lastBash = null;
    const command = toolName === "bash" && typeof args.command === "string" ? args.command.trim() : "";
    const preservesVerification = toolName === "bash" &&
      (isVerificationCommand(command) || this.isReadOnlyDiagnostic(command));
    if (!preservesVerification) this.lastVerification = null;
    this.seenSinceChange.clear();
    const target = typeof args.filePath === "string" ? this.resolve(args.filePath) : null;
    if (SINGLE_FILE_WRITERS.has(toolName) && target) {
      for (const [key, read] of this.reads) {
        if (read.resolvedPath === target) this.reads.delete(key);
      }
    } else {
      this.reads.clear();
    }

    this.seenSinceChange.add(this.callKey(toolName, args));
    if (toolName === "bash" && typeof args.command === "string") {
      const call = { toolCallId, step, output };
      this.lastBash = !isError ? { command: command, call } : null;
      if (isVerificationCommand(command)) this.lastVerification = { command, call };
    }
  }

  private callKey(toolName: string, args: Record<string, unknown>): string {
    if (toolName === "read_file") return `read_file:${this.readKey(args) ?? JSON.stringify(args)}`;
    if (toolName === "bash" && typeof args.command === "string") return `bash:${args.command.trim()}`;
    return `${toolName}:${JSON.stringify(args)}`;
  }

  private readKey(args: Record<string, unknown>): string | null {
    if (typeof args.filePath !== "string" || !args.filePath) return null;
    const offset = Math.max(1, toInt(args.offset, 1));
    const limit = Math.max(1, Math.min(toInt(args.limit, READ_DEFAULT_LIMIT), READ_MAX_LIMIT));
    return `${this.resolve(args.filePath)}:${offset}:${limit}`;
  }

  private isReadOnlyDiagnostic(command: string): boolean {
    return /^(?:git\s+(?:status|diff|log|show|branch|rev-parse|ls-files|diff-tree|config\s+--get)|pwd|ls|find|rg|grep|cat|head|tail|wc|stat|file|tree|which|command\s+-v)(?:\s|$)/i.test(command);
  }

  private resolve(filePath: string): string {
    return path.resolve(this.cwd, filePath);
  }

  private isCurrentRead(read: CachedRead): boolean {
    if (!read.revision) return false;
    let fd: number | undefined;
    try {
      fd = openSync(read.resolvedPath, constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      // Let the regular read path handle large files and non-file outputs.
      if (!stat.isFile() || stat.size > 1024 * 1024) return false;
      const bytes = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = readSync(fd, bytes, length, bytes.length - length, null);
        if (count === 0) break;
        length += count;
      }
      return length === stat.size && createHash("sha256").update(bytes.subarray(0, length)).digest("hex") === read.revision;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  private isVisible(call: CachedCall, step: number, visibleMessages: ChatMessage[]): boolean {
    if (call.step === step) return true;
    return visibleMessages.some(
      (m) => m.role === "tool" && m.tool_call_id === call.toolCallId && this.visibleOutputMatches(m.content, call.output)
    );
  }

  private visibleOutputMatches(content: unknown, output: string): boolean {
    if (content === output) return true;
    if (typeof content === "string") {
      /* History request views prefix tool results with a transcript reference. */
      return content.replace(/^\[transcript [^\]]+\]\n/, "") === output;
    }
    return Array.isArray(content) && content.some(part =>
      part && typeof part === "object" && "text" in part && typeof part.text === "string" &&
      this.visibleOutputMatches(part.text, output)
    );
  }
}
