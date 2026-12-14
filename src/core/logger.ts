import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import type { TokenUsage } from "./types";
import { redactSensitiveData, redactSensitiveText } from "../utils/redaction";
import type { RequestDiagnostic } from "../provider/operator";

export const LOGS_DIR = path.join(os.homedir(), ".morpheus", "logs");

export type RequestPurpose = "model_step" | "synthesis" | "title_generation" | "context_recovery" | "worker";

interface RequestLedger {
  modelSteps: number;
  logicalCalls: number;
  transportAttempts: number;
  toolCalls: number;
  reportedPromptTokens: number;
  reportedCompletionTokens: number;
  requestUsageUnavailable: number;
  purposes: Record<RequestPurpose, number>;
}

function emptyRequestLedger(): RequestLedger {
  return {
    modelSteps: 0, logicalCalls: 0, transportAttempts: 0, toolCalls: 0,
    reportedPromptTokens: 0, reportedCompletionTokens: 0,
    requestUsageUnavailable: 0,
    purposes: { model_step: 0, synthesis: 0, title_generation: 0, context_recovery: 0, worker: 0 },
  };
}

const DEFAULT_MAX_LOG_CHARS = 32_000;

function redactError(error: string): string {
  return redactSensitiveText(error).slice(0, 2000);
}

function redactLogText(text: string, maxChars = DEFAULT_MAX_LOG_CHARS): string {
  const redacted = redactSensitiveText(text);
  if (redacted.length <= maxChars) return redacted;
  return `${redacted.slice(0, maxChars)}\n... [truncated ${redacted.length - maxChars} chars]`;
}

export class SessionLogger {
  private logPath: string = "";
  private latestPath: string = "";
  private startTime: number = Date.now();
  private buffer: string[] = [];
  private requestLedger = emptyRequestLedger();

  constructor() {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const id = Math.random().toString(36).slice(2, 8);
    this.logPath = path.join(LOGS_DIR, `session_${timestamp}_${id}.log`);
    this.latestPath = path.join(LOGS_DIR, "latest.log");
  }

  getLogPath(): string {
    return this.logPath;
  }

  getLatestPath(): string {
    return this.latestPath;
  }

  async init(task: string, cwd: string, model: string, tokenBudget?: number, sessionId?: string) {
    try {
      await fs.mkdir(LOGS_DIR, { recursive: true });
      this.startTime = Date.now();
      if (sessionId) {
        const safeSessionId = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
        this.logPath = path.join(LOGS_DIR, `session_${safeSessionId}.log`);
      }
      const header = [
        "============================================================",
        `MORPHEUS SESSION LOG - ${new Date().toISOString()}`,
        ...(sessionId ? [`Session ID: ${sessionId}`] : []),
        `CWD: ${redactError(cwd)}`,
        `Model: ${redactError(model)}`,
        ...(tokenBudget ? [`Token Budget: ${tokenBudget.toLocaleString()} total`] : []),
        `Task: ${redactLogText(task, 8000)}`,
        "============================================================",
        "",
      ].join("\n");
      this.buffer.push(header);
      await this.flush();
    } catch {
    }
  }

  async logStep(step: number) {
    this.requestLedger.modelSteps++;
    this.buffer.push(`\n[STEP ${step}] ----------------------------------------`);
    await this.flush();
  }

  async logRequest(record: RequestDiagnostic, purpose: RequestPurpose = "model_step") {
    const usage = record.usage;
    this.requestLedger.logicalCalls++;
    this.requestLedger.purposes[purpose]++;
    this.requestLedger.transportAttempts += record.retryCount + 1;
    if (!usage || usage.reported === false) this.requestLedger.requestUsageUnavailable++;
    else {
      this.requestLedger.reportedPromptTokens += usage.promptTokens;
      this.requestLedger.reportedCompletionTokens += usage.completionTokens;
    }
    const safe = { requestId: record.requestId, model: redactError(record.model), servedRoute: record.servedRoute ? redactError(record.servedRoute) : undefined, gatewayRequestId: record.gatewayRequestId ? redactError(record.gatewayRequestId) : undefined, messageCount: record.messageCount, toolCount: record.toolCount, bodyBytes: record.bodyBytes, systemBytes: record.systemBytes, toolSchemaBytes: record.toolSchemaBytes, durationMs: record.durationMs, firstEventMs: record.firstEventMs, httpStatus: record.httpStatus, retryCount: record.retryCount, outcome: record.outcome, errorCategory: record.errorCategory, finishReason: record.finishReason, usage: usage ? { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, totalTokens: usage.totalTokens, reported: usage.reported, cachedInputTokens: usage.cachedInputTokens } : undefined };
    this.buffer.push(`[MODEL REQUEST] ${JSON.stringify({ purpose, ...safe })}`);
    await this.flush();
  }

  async logReasoning(step: number, reasoning: string) {
    if (!reasoning.trim()) return;
    this.buffer.push(`\n[REASONING] Step ${step}:\n${redactLogText(reasoning)}\n`);
    await this.flush();
  }

  async logRetry(step: number, info: { attempt: number; delayMs: number; error: string }) {
    this.buffer.push(`[RETRY] Step ${step}: attempt ${info.attempt}, delay ${info.delayMs}ms | ${redactError(info.error)}`);
    await this.flush();
  }

  async logSteering(step: number, instruction: string) {
    if (!instruction.trim()) return;
    this.buffer.push(`[STEERING] Step ${step}: ${redactLogText(instruction, 4000)}`);
    await this.flush();
  }

  async logAssistantStepText(step: number, text: string) {
    if (!text.trim()) return;
    this.buffer.push(`\n[ASSISTANT STEP TEXT] Step ${step}:\n${redactLogText(text)}\n`);
    await this.flush();
  }

  async logToolCall(step: number, name: string, args: Record<string, unknown>) {
    this.requestLedger.toolCalls++;
    const serializedArgs = redactLogText(JSON.stringify(redactSensitiveData(args), null, 2));
    this.buffer.push(`[TOOL CALL] ${name}\nArguments:\n${serializedArgs}`);
    await this.flush();
  }

  async logToolResult(step: number, name: string, output: string, isError: boolean) {
    const status = isError ? "FAILED" : "SUCCESS";
    this.buffer.push(`[TOOL RESULT] ${name} (${status})\nOutput:\n${redactLogText(output)}\n`);
    await this.flush();
  }

  async logUsage(
    step: number,
    promptTokens: number,
    completionTokens: number,
    details: { reported?: boolean; cachedInputTokens?: number; cacheCreationInputTokens?: number; reasoningTokens?: number } = {}
  ) {
    const breakdown = [
      details.cachedInputTokens ? `${details.cachedInputTokens.toLocaleString()} cached` : "",
      details.cacheCreationInputTokens ? `${details.cacheCreationInputTokens.toLocaleString()} cache-write` : "",
      details.reasoningTokens ? `${details.reasoningTokens.toLocaleString()} reasoning` : "",
      details.reported === false ? "provider usage unavailable" : "",
    ].filter(Boolean).join(" | ");
    this.buffer.push(`[USAGE] Step ${step}: ${promptTokens.toLocaleString()} in | ${completionTokens.toLocaleString()} out${breakdown ? ` | ${breakdown}` : ""}`);
    await this.flush();
  }

  async logToolTiming(step: number, name: string, durationMs: number, outputBytes: number) {
    this.buffer.push(`[TOOL METRIC] Step ${step}: ${name} ${durationMs}ms, ${outputBytes} output bytes`);
    await this.flush();
  }

  async logStopReason(reason: string, error?: string) {
    this.buffer.push(`[TURN OUTCOME] ${reason}`);
    if (error) this.buffer.push(`[ERROR] ${redactError(error)}`);
    await this.flush();
  }

  async logAssistantResponse(text: string) {
    this.buffer.push(`\n[ASSISTANT RESPONSE]\n${redactLogText(text)}\n`);
    await this.flush();
  }

  async logFinish(usage: TokenUsage, aborted = false) {
    const duration = ((Date.now() - this.startTime) / 1000).toFixed(2);
    const summary = [
      "",
      "============================================================",
      `SESSION COMPLETED in ${duration}s (Aborted: ${aborted})`,
      `Token Usage: ${usage.promptTokens.toLocaleString()} in | ${usage.completionTokens.toLocaleString()} out | ${usage.totalTokens.toLocaleString()} total` +
        (usage.peakContextTokens
          ? ` | Peak Context: ${usage.peakContextTokens.toLocaleString()}/${usage.contextLimit ? usage.contextLimit.toLocaleString() : "?"}`
          : "") +
        (usage.cachedInputTokens ? ` | Cached input: ${usage.cachedInputTokens.toLocaleString()}` : "") +
        (usage.cacheCreationInputTokens ? ` | Cache writes: ${usage.cacheCreationInputTokens.toLocaleString()}` : "") +
        (usage.reported === false ? " | Provider usage unavailable" : ""),
      `REQUEST LEDGER: ${JSON.stringify({ ...this.requestLedger, estimatedUsage: "unavailable", contextOverheadTokens: "unknown", workerTotals: "unknown" })}`,
      "============================================================",
      "",
    ].join("\n");
    this.buffer.push(summary);
    await this.flush();

    /* Atomically update latest.log once at session finish to avoid quadratic disk read/writes */
    try {
      await fs.copyFile(this.logPath, this.latestPath);
    } catch {
    }
  }

  private async flush() {
    if (this.buffer.length === 0) return;
    const content = this.buffer.join("\n") + "\n";
    this.buffer = [];
    try {
      await fs.appendFile(this.logPath, content, "utf-8");
    } catch {
    }
  }
}
