import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ToolCall,
  ToolDefinition,
  TokenUsage,
} from "../core/types";
import { resolveModelContext as lookupModelContext } from "./modelContext";
import { EndpointPool, loadEndpointPool, shouldRotate, type EndpointEntry } from "./pool";
import {
  OPENCODE_GO_BASE_URL,
  buildOpenCodeHeaders,
  getOpenCodeApiKey,
  isOpenCodeGoModel,
  stripOpenCodeGoPrefix,
} from "./opencodeGo";

export interface OperatorConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
  reasoningEffort?: string;
  defaultHeaders?: Record<string, string>;
  isLocal?: boolean;
  numCtx?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  promptCacheKey?: string;
  /** Round-robin endpoints. When absent, the pool is read from MORPHEUS_POOL / endpointPool in config.json. */
  pool?: EndpointEntry[];
  onRequestDiagnostic?: (record: RequestDiagnostic) => void | Promise<void>;
}

export interface RequestDiagnostic {
  requestId: string; model: string; messageCount: number; toolCount: number;
  durationMs: number; outcome: "completed" | "error" | "aborted";
  finishReason?: string; usage?: TokenUsage;
  bodyBytes?: number; systemBytes?: number; toolSchemaBytes?: number;
  httpStatus?: number; retryCount: number; firstEventMs?: number; servedRoute?: string; gatewayRequestId?: string;
  route?: string; failoverFrom?: string[];
  errorCategory?: "http" | "transport" | "aborted" | "stream";
}

export interface StreamEvent {
  type: "text" | "reasoning" | "tool_call" | "usage" | "finish" | "route";
  text?: string;
  reasoning?: string;
  toolCall?: ToolCall;
  usage?: TokenUsage;
  finishReason?: string;
  route?: string;
  failoverFrom?: string[];
}

export interface ChatStreamOptions {
  messages: ChatMessage[];
  tools?: Record<string, ToolDefinition> | ToolDefinition[];
  system?: string;
  parallelToolCalls?: boolean | null;
  abortSignal?: AbortSignal;
  maxTokens?: number;
  promptCacheKey?: string;
  reasoningEffort?: string;
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  arguments: string;
}

export function isParallelToolOptionError(message: string): boolean {
  return /parallel_tool_calls/i.test(message) &&
    /unsupported|not supported|not allowed|unrecognized|unknown|unexpected|invalid|not permitted/i.test(message);
}

const MAX_TOOL_CALLS_PER_RESPONSE = 128;
const MAX_TOOL_ARGUMENT_BYTES = 1024 * 1024;

function resolveContextSize(configured: number | undefined, fallback: number): number {
  const fromEnv = process.env.MORPHEUS_NUM_CTX
    ? Number(process.env.MORPHEUS_NUM_CTX)
    : undefined;
  const candidate = configured ?? fromEnv;
  return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0
    ? candidate
    : fallback;
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
/* ECONNREFUSED is left out so a stopped proxy fails fast instead of backing off. */
const RETRYABLE_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const MAX_RETRY_DELAY_MS = 30_000;

function isRetryableNetworkError(err: unknown): boolean {
  if (!(err instanceof Error) || err.name === "AbortError") return false;
  const code = (err as { cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code;
  return typeof code === "string" && RETRYABLE_NETWORK_CODES.has(code);
}

export function parseRetryAfterMs(header: string | null, now: number = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abortError = () => new DOMException("The operation was aborted.", "AbortError");
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/* Transforms internal chat messages into OpenAI-compatible payload format. */
export function formatMessagesForPayload(
  messages: ChatMessage[],
  system?: string
): Record<string, unknown>[] {
  const rawMessages: Record<string, unknown>[] = [];

  if (system) {
    rawMessages.push({ role: "system", content: system });
  }

  for (const msg of messages) {
    if (msg.role === "system") {
      rawMessages.push({ role: "system", content: msg.content });
    } else if (msg.role === "user") {
      rawMessages.push({ role: "user", content: msg.content });
    } else if (msg.role === "assistant") {
      const item: Record<string, unknown> = {
        role: "assistant",
        content: msg.content || null,
      };
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        item.tool_calls = msg.tool_calls;
      }
      rawMessages.push(item);
    } else if (msg.role === "tool") {
      const strContent =
        typeof msg.content === "string"
          ? msg.content
          : JSON.stringify(msg.content);
      rawMessages.push({
        role: "tool",
        tool_call_id: msg.tool_call_id || "call_default",
        name: msg.name,
        content: strContent,
      });
    }
  }

  return rawMessages;
}

/* Formats registered tools into OpenAI function call definition specs with deterministic ordering for prompt cache stability. */
export function formatToolsForPayload(
  tools?: Record<string, ToolDefinition> | ToolDefinition[]
): Record<string, unknown>[] | undefined {
  if (!tools) return undefined;
  const toolList = (Array.isArray(tools) ? tools : Object.values(tools))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name));
  if (toolList.length === 0) return undefined;

  return toolList.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

/* Flushes all accumulated streaming tool calls into discrete stream events. */
export function flushAccumulatedToolCalls(
  toolCallsByIndex: Map<number, AccumulatedToolCall>
): StreamEvent[] {
  const events: StreamEvent[] = [];
  const seenIds = new Set<string>();
  for (const tc of toolCallsByIndex.values()) {
    if (tc.id && seenIds.has(tc.id)) throw new Error("[Operator] Duplicate tool call ID in provider response");
    if (tc.id) seenIds.add(tc.id);
    events.push({
      type: "tool_call",
      toolCall: {
        id: tc.id || `call_${Math.random().toString(36).slice(2, 9)}`,
        type: "function",
        function: {
          name: tc.name,
          arguments: tc.arguments,
        },
      },
    });
  }
  toolCallsByIndex.clear();
  return events;
}

export class Operator {
  private apiKey: string;
  private baseURL: string;
  private model: string;
  private reasoningEffort?: string;
  private defaultHeaders: Record<string, string>;
  private isLocal: boolean;
  private isOpenCodeGo: boolean;
  private numCtx: number;
  private contextLimitExplicit: boolean;
  private maxRetries: number;
  private retryBaseDelayMs: number;
  private promptCacheKey?: string;
  private pool: EndpointPool | null = null;
  private readonly withoutParallelToolFlag = new Set<string>();
  private onRequestDiagnostic?: OperatorConfig["onRequestDiagnostic"];

  constructor(config: OperatorConfig = {}) {
    const envContext = process.env.MORPHEUS_NUM_CTX ? Number(process.env.MORPHEUS_NUM_CTX) : undefined;
    this.contextLimitExplicit =
      (typeof config.numCtx === "number" && Number.isSafeInteger(config.numCtx) && config.numCtx > 0) ||
      (typeof envContext === "number" && Number.isSafeInteger(envContext) && envContext > 0);
    this.maxRetries = Math.max(0, config.maxRetries ?? 3);
    this.retryBaseDelayMs = Math.max(0, config.retryBaseDelayMs ?? 1000);
    this.promptCacheKey = config.promptCacheKey;
    this.reasoningEffort = config.reasoningEffort || process.env.MORPHEUS_REASONING_EFFORT;
    this.onRequestDiagnostic = config.onRequestDiagnostic;

    /* Differentiate Neo router proxy on port 8787 from local Ollama */
    const isNeo = Boolean(
      (config.baseURL && config.baseURL.includes("8787")) ||
        (process.env.MORPHEUS_BASE_URL && process.env.MORPHEUS_BASE_URL.includes("8787"))
    );

    const isLocalConfig =
      !isNeo &&
      (Boolean(config.isLocal) ||
        process.env.MORPHEUS_LOCAL === "true" ||
        Boolean(
          config.baseURL &&
            (config.baseURL.includes("11434") ||
              (config.baseURL.includes("localhost") && !config.baseURL.includes("8787")))
        ) ||
        Boolean(
          process.env.MORPHEUS_BASE_URL &&
            (process.env.MORPHEUS_BASE_URL.includes("11434") ||
              (process.env.MORPHEUS_BASE_URL.includes("localhost") && !process.env.MORPHEUS_BASE_URL.includes("8787")))
        ));

    this.isLocal = isLocalConfig;
    this.isOpenCodeGo = !this.isLocal && isOpenCodeGoModel(config.model);

    if (this.isLocal) {
      this.baseURL =
        config.baseURL ||
        process.env.MORPHEUS_BASE_URL ||
        "http://localhost:11434/v1";

      this.apiKey =
        config.apiKey ||
        process.env.MORPHEUS_API_KEY ||
        process.env.OPENAI_API_KEY ||
        "ollama";

      this.model =
        config.model ||
        process.env.MORPHEUS_LOCAL_MODEL ||
        "qwen2.5-coder:7b";

      this.numCtx = resolveContextSize(config.numCtx, 32768);
    } else if (this.isOpenCodeGo) {
      this.baseURL = OPENCODE_GO_BASE_URL;
      this.apiKey = getOpenCodeApiKey() || config.apiKey || "";
      this.model = config.model!;
      this.numCtx = resolveContextSize(config.numCtx, 1_000_000);
    } else {
      this.baseURL =
        config.baseURL ||
        process.env.MORPHEUS_BASE_URL ||
        "http://127.0.0.1:8787/v1";

      this.apiKey =
        config.apiKey ||
        process.env.MORPHEUS_API_KEY ||
        process.env.OPENROUTER_API_KEY ||
        process.env.OPENAI_API_KEY ||
        "neo";

      this.model =
        config.model ||
        process.env.MORPHEUS_MODEL ||
        "flash";

      this.numCtx = resolveContextSize(config.numCtx, 128000);
    }

    this.defaultHeaders = config.defaultHeaders || {};
    this.pool = this.isOpenCodeGo ? null : (config.pool?.length ? new EndpointPool(config.pool) : loadEndpointPool());
  }

  /** Endpoint actually used for a request: pooled round-robin, else the configured single endpoint. */
  private requestTarget(): { baseURL: string; apiKey: string; name?: string } {
    const picked = this.pool?.pick(this.model) ?? null;
    if (!picked) return { baseURL: this.baseURL, apiKey: this.apiKey };
    return { baseURL: picked.baseURL, apiKey: picked.apiKey || this.apiKey, name: picked.name };
  }

  /** Which endpoints are configured and how each is behaving. */
  poolStatus(): Array<{ name: string; served: number; failures: number; coolingDownMs: number; lastStatus?: number }> {
    return this.pool?.snapshot() ?? [];
  }

  getModel(): string {
    return this.model;
  }

  getReasoningEffort(): string | undefined {
    return this.reasoningEffort;
  }

  setReasoningEffort(effort?: string): void {
    this.reasoningEffort = effort;
  }

  getBaseURL(): string {
    return this.baseURL;
  }

  getIsLocal(): boolean {
    return this.isLocal;
  }

  getNumCtx(): number {
    return this.numCtx;
  }

  async resolveModelContext(signal?: AbortSignal): Promise<number> {
    if (this.contextLimitExplicit) return this.numCtx;
    const context = await lookupModelContext(this.baseURL, this.model, signal, {
      "Authorization": `Bearer ${this.apiKey}`,
      ...this.defaultHeaders,
    });
    if (context !== undefined) this.numCtx = context;
    return this.numCtx;
  }

  /* Computes safe token threshold before context overflow, reserving generation headroom */
  getContextSafetyLimit(): number {
    return Math.max(1, this.numCtx - this.getCompletionTokenLimit());
  }

  getCompletionTokenLimit(): number {
    return Math.max(1, Math.min(8192, Math.floor(this.numCtx * 0.15)));
  }

    /* Only the request is retried; once streaming starts, events have already reached the caller. */
  private async fetchWithRetry(url: string, init: RequestInit, onRetry?: () => void): Promise<Response> {
    const signal = init.signal ?? undefined;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(url, init);
      } catch (err: unknown) {
        if (attempt >= this.maxRetries || signal?.aborted || !isRetryableNetworkError(err)) throw err;
        onRetry?.();
        await abortableSleep(this.backoffDelay(attempt), signal);
        continue;
      }

      if (response.ok || attempt >= this.maxRetries || !RETRYABLE_STATUSES.has(response.status)) {
        return response;
      }

      const retryAfter = parseRetryAfterMs(response.headers.get("retry-after"));
      if (retryAfter !== undefined && retryAfter > MAX_RETRY_DELAY_MS) return response;

      await response.body?.cancel().catch(() => {});
      onRetry?.();
      await abortableSleep(retryAfter ?? this.backoffDelay(attempt), signal);
    }
  }

  private backoffDelay(attempt: number): number {
    const base = this.retryBaseDelayMs * 2 ** attempt;
    return Math.min(MAX_RETRY_DELAY_MS, base * (0.75 + Math.random() * 0.5));
  }

  async *chatStream(options: ChatStreamOptions): AsyncGenerator<StreamEvent> {
    const requestId = randomUUID();
    const started = Date.now();
    let outcome: RequestDiagnostic["outcome"] = "aborted";
    let finishReason: string | undefined;
    let usage: TokenUsage | undefined;
    let route: string | undefined;
    let failoverFrom: string[] | undefined;
    const metrics: Pick<RequestDiagnostic, "httpStatus" | "retryCount" | "firstEventMs" | "servedRoute" | "gatewayRequestId" | "errorCategory" | "bodyBytes" | "systemBytes" | "toolSchemaBytes"> = { retryCount: 0 };
    try {
      for await (const event of this.chatStreamInner(options, requestId, metrics)) {
        if (metrics.firstEventMs === undefined && (event.type === "text" || event.type === "reasoning" || event.type === "tool_call")) metrics.firstEventMs = Math.max(0, Date.now() - started);
        if (event.type === "finish") finishReason = event.finishReason;
        if (event.type === "usage") usage = event.usage;
        if (event.type === "route" && event.route) {
          route = event.route;
          if (event.failoverFrom?.length) failoverFrom = event.failoverFrom;
        }
        yield event;
      }
      outcome = options.abortSignal?.aborted ? "aborted" : "completed";
    } catch (error) {
      outcome = options.abortSignal?.aborted || (error instanceof Error && error.name === "AbortError") ? "aborted" : "error";
      metrics.errorCategory = outcome === "aborted" ? "aborted" : metrics.httpStatus !== undefined && metrics.httpStatus >= 400 ? "http" : metrics.httpStatus === undefined ? "transport" : "stream";
      throw error;
    } finally {
      try {
        await this.onRequestDiagnostic?.({ requestId, model: this.model, messageCount: options.messages.length, toolCount: Array.isArray(options.tools) ? options.tools.length : Object.keys(options.tools ?? {}).length, durationMs: Math.max(0, Date.now() - started), outcome, finishReason, usage, ...(route ? { route } : {}), ...(failoverFrom?.length ? { failoverFrom } : {}), ...metrics });
      } catch { /* Diagnostics must not interrupt a model request. */ }
    }
  }

  private async *chatStreamInner(options: ChatStreamOptions, requestId: string, metrics: Pick<RequestDiagnostic, "httpStatus" | "retryCount" | "servedRoute" | "gatewayRequestId" | "bodyBytes" | "systemBytes" | "toolSchemaBytes">): AsyncGenerator<StreamEvent> {
    const rawMessages = formatMessagesForPayload(options.messages, options.system);

    if (this.isOpenCodeGo && !this.apiKey) {
      throw new Error(
        "No OPENCODE_API_KEY configured. Set OPENCODE_API_KEY in ~/.morpheus/.env to use OpenCode Go directly."
      );
    }

    const effort = options.reasoningEffort ?? this.reasoningEffort;

    const payload: Record<string, unknown> = {
      model: this.isOpenCodeGo ? stripOpenCodeGoPrefix(this.model) : this.model,
      messages: rawMessages,
      stream: true,
      max_tokens: Math.min(options.maxTokens ?? Infinity, this.getCompletionTokenLimit()),
      stream_options: { include_usage: true },
      ...(effort ? { reasoning_effort: effort } : {}),
    };

    if (this.isLocal) {
      payload.options = {
        num_ctx: this.numCtx,
      };
    }

    const formattedTools = formatToolsForPayload(options.tools);
    metrics.systemBytes = Buffer.byteLength(options.system ?? "", "utf8");
    metrics.toolSchemaBytes = formattedTools ? Buffer.byteLength(JSON.stringify(formattedTools), "utf8") : 0;
    if (formattedTools) payload.tools = formattedTools;
    const promptCacheKey = options.promptCacheKey ?? this.promptCacheKey;

    /* Rotate across the pool: a throttled free tier cools down while the request
     * that hit it is retried somewhere else, so one 429 no longer ends the turn. */
    const maxRotations = this.pool ? Math.min(Math.max(this.pool.size, 1), 4) : 1;
    let response: Response | undefined;
    let errorText = "";
    for (let attempt = 0; attempt < maxRotations; attempt++) {
      const target = this.requestTarget();
      const isNeoProxy = !this.isOpenCodeGo && /(?:localhost|127\.0\.0\.1):8787(?:\/|$)/.test(target.baseURL);
      if (promptCacheKey && isNeoProxy) payload.prompt_cache_key = promptCacheKey;
      else delete payload.prompt_cache_key;
      if (formattedTools && options.parallelToolCalls !== null && !this.withoutParallelToolFlag.has(target.baseURL)) {
        payload.parallel_tool_calls = options.parallelToolCalls ?? false;
      } else {
        delete payload.parallel_tool_calls;
      }
      const send = () => {
        const body = JSON.stringify(payload);
        metrics.bodyBytes = Buffer.byteLength(body, "utf8");
        return this.fetchWithRetry(`${target.baseURL}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${target.apiKey}`,
            "HTTP-Referer": "https://github.com/morpheus",
            "X-Title": "Morpheus",
            ...this.defaultHeaders,
            ...(this.isOpenCodeGo ? buildOpenCodeHeaders(promptCacheKey || requestId) : {}),
            ...(isNeoProxy ? { "X-Request-ID": requestId } : {}),
            ...(effort ? { "X-Reasoning-Effort": effort } : {}),
          },
          body,
          signal: options.abortSignal,
        }, () => { metrics.retryCount++; });
      };
      try {
        response = await send();
        if (payload.parallel_tool_calls === true && [400, 422].includes(response.status)) {
          errorText = await response.text();
          if (isParallelToolOptionError(errorText)) {
            this.withoutParallelToolFlag.add(target.baseURL);
            delete payload.parallel_tool_calls;
            errorText = "";
            metrics.retryCount++;
            response = await send();
          }
        }
      } catch (error) {
        if (!this.pool || !target.name) throw error;
        this.pool.report(target.name, "network");
        if (attempt + 1 >= maxRotations) throw error;
        metrics.retryCount++;
        continue;
      }
      metrics.httpStatus = response.status;
      metrics.gatewayRequestId = response.headers.get("x-request-id") ?? undefined;
      if (target.name) this.pool?.report(target.name, response.status);
      if (response.ok || !this.pool || !shouldRotate(response.status)) break;
      errorText = await response.text();
      if (attempt + 1 >= maxRotations) break;
      metrics.retryCount++;
    }

    if (!response) throw new Error("[Operator] No endpoint produced a response.");
    if (!response.ok) {
      if (!errorText) errorText = await response.text();
      throw new Error(`[Operator HTTP ${response.status}] ${errorText}`);
    }

    if (!response.body) {
      throw new Error("[Operator] Response body is null");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    const toolCallsByIndex = new Map<number, AccumulatedToolCall>();
    let lastFinishReason: string | undefined;
    let usageSeen = false;

    try {
      stream: while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
        if (done) {
          buffer += decoder.decode();
          if (buffer && !buffer.endsWith("\n")) buffer += "\n";
        }
        const lines = buffer.split("\n");
        buffer = done ? "" : lines.pop() ?? "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;

          const dataStr = trimmed.slice(5).trim();
          if (dataStr === "[DONE]") {
            if (!lastFinishReason && toolCallsByIndex.size === 0) lastFinishReason = "stop";
            break stream;
          }
          let parsed: any;
          try {
            parsed = JSON.parse(dataStr);
          } catch {
            continue;
          }

          /* Surface upstream errors rather than silently skipping them */
          if (parsed.error) {
            const errorMsg =
              typeof parsed.error === "string"
                ? parsed.error
                : parsed.error.message || JSON.stringify(parsed.error);
            throw new Error(`[Upstream Error] ${errorMsg}`);
          }

          if (typeof parsed.x_neo_route === "string" && parsed.x_neo_route.trim()) {
            const servedRoute = parsed.x_neo_route.trim();
            const failoverFrom = Array.isArray(parsed.x_neo_failover_from)
              ? parsed.x_neo_failover_from.filter((v: unknown): v is string => typeof v === "string")
              : [];
            metrics.servedRoute = servedRoute.slice(0, 256);
            yield {
              type: "route",
              route: servedRoute,
              ...(failoverFrom.length > 0 ? { failoverFrom } : {}),
            };
          }

          if (parsed.usage) {
            usageSeen = true;
            yield {
              type: "usage",
              usage: {
                promptTokens: parsed.usage.prompt_tokens ?? 0,
                completionTokens: parsed.usage.completion_tokens ?? 0,
                totalTokens: parsed.usage.total_tokens ?? 0,
                reported:
                  parsed.usage.reported !== false &&
                  (typeof parsed.usage.prompt_tokens === "number" || typeof parsed.usage.completion_tokens === "number"),
                cachedInputTokens:
                  parsed.usage.cached_input_tokens ?? parsed.usage.prompt_tokens_details?.cached_tokens ?? parsed.usage.prompt_cache_hit_tokens,
                cacheCreationInputTokens: parsed.usage.cache_creation_input_tokens,
                reasoningTokens:
                  parsed.usage.reasoning_tokens ?? parsed.usage.completion_tokens_details?.reasoning_tokens,
              },
            };
          }

          const choice = parsed.choices?.[0];
          if (!choice) continue;

          const delta = choice.delta;
          if (delta) {
            if (delta.content) {
              yield { type: "text", text: delta.content };
            }

            const reasoningDelta = delta.reasoning || delta.reasoning_content;
            if (reasoningDelta) {
              yield { type: "reasoning", reasoning: reasoningDelta };
            }

            if (delta.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                if (!toolCallsByIndex.has(idx)) {
                  if (toolCallsByIndex.size >= MAX_TOOL_CALLS_PER_RESPONSE) {
                    throw new Error(`[Operator] Stream exceeded the ${MAX_TOOL_CALLS_PER_RESPONSE} tool-call limit`);
                  }
                  toolCallsByIndex.set(idx, { id: "", name: "", arguments: "" });
                }
                const current = toolCallsByIndex.get(idx)!;
                if (tc.id) current.id = tc.id;
                if (tc.function?.name) current.name += tc.function.name;
                if (tc.function?.arguments) {
                  current.arguments += tc.function.arguments;
                  if (Buffer.byteLength(current.arguments, "utf8") > MAX_TOOL_ARGUMENT_BYTES) {
                    toolCallsByIndex.delete(idx);
                    throw new Error(`[Operator] Tool-call arguments exceeded ${MAX_TOOL_ARGUMENT_BYTES} bytes`);
                  }
                }
              }
            }
          }

          if (choice.finish_reason) {
            lastFinishReason = choice.finish_reason;
          }

        }

        if (done) break;
      }

      // A choice finish reason is provider completion metadata. EOF alone is not.
      // Wait until the body ended cleanly so a later transport error cannot commit calls.
      if (!usageSeen) yield { type: "usage", usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, reported: false } };
      if (!lastFinishReason) throw new Error("[Operator] Stream ended before a terminal finish reason or [DONE] marker");
      if (lastFinishReason === "tool_calls" || lastFinishReason === "function_call") {
        yield* flushAccumulatedToolCalls(toolCallsByIndex);
      }
      yield { type: "finish", finishReason: lastFinishReason };
    } finally {
      reader.releaseLock();
    }
  }
}
