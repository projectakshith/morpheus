import type { Engagement } from "./engagement";
import type { RepresentationStyle } from "./representation";
import type { PersonaMode, PersonaVoice } from "./persona";

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface ToolCallFunction {
  name: string;
  arguments: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: ToolCallFunction;
}

export interface FileReadSnapshot {
  path: string;
  revision: string;
  outputHash: string;
}

export interface ChatMessage {
  /** Stable local transcript reference; never sent as a provider message field. */
  id?: string;
  recordedAt?: number;
  role: MessageRole;
  content: string | any;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  isError?: boolean;
  /** Local provenance from a successful file read. The provider only receives its tool result text. */
  fileReadSnapshot?: FileReadSnapshot;
  /** Screenshots attached on behalf of a tool result rather than typed by the user. */
  toolVisual?: boolean;
}

export type CoreMessage = ChatMessage;

export type ToolOutcomeStatus =
  | "success"
  | "error"
  | "invalid_arguments"
  | "cancelled"
  | "timed_out"
  | "unavailable"
  | "conflict"
  | "observed_http_error"
  | "partial"
  | "unknown";

export interface ToolInvocationContext {
  invocationId: string;
  sessionId?: string;
  startedAt: number;
  signal?: AbortSignal;
}

export interface ToolResult<TMetadata = Record<string, unknown>> {
  output: string;
  status?: ToolOutcomeStatus;
  metadata?: TMetadata;
}

export interface ToolParameterSchema {
  type: string | string[];
  description?: string;
  enum?: unknown[];
  items?: ToolParameterSchema;
  properties?: Record<string, ToolParameterSchema>;
  required?: string[];
  [keyword: string]: unknown;
}

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, ToolParameterSchema>;
  required?: string[];
  [keyword: string]: unknown;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** MCP read-only hint; safe to run beside other independent reads. */
  parallelSafe?: boolean;
  parameters: ToolJsonSchema;
  execute: (args: Record<string, any>, cwd?: string, signal?: AbortSignal, context?: ToolInvocationContext) => Promise<ToolResult | string>;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  peakContextTokens?: number;
  contextLimit?: number;
  /** False means the provider did not supply accounting; counts are not locally estimated. */
  reported?: boolean;
  /** Provider-reported cached input token detail (already included in promptTokens where applicable). */
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  reasoningTokens?: number;
  byModel?: Record<string, {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedInputTokens?: number;
    cacheCreationInputTokens?: number;
    reasoningTokens?: number;
    reported?: boolean;
  }>;
}

export type AgentStopReason =
  | "completed"
  | "aborted"
  | "error"
  | "token_budget"
  | "context_limit"
  | "step_limit"
  | "output_limit"
  | "loop_guard"
  | "truncated_tool"
  | "refused";

export type PermissionMode = "guarded" | "fullAccess";

export type FindingSeverity = "critical" | "high" | "medium" | "low";

export interface Finding {
  topic: string;
  takeaway: string;
  severity?: FindingSeverity;
  endpoint?: string;
}

export type RefusalKind = "none" | "hard" | "partial" | "clarify";

export interface RefusalRecord {
  id: string;
  kind: Exclude<RefusalKind, "none">;
  text: string;
  model: string;
  retrying: boolean;
  createdAt: number;
}

export interface Skill {
  name: string;
  category: string;
  description: string;
  triggers: string[];
  content: string;
  path: string;
}

export interface Rule {
  name: string;
  description?: string;
  content: string;
  path: string;
}

export interface AgentContext {
  cwd: string;
  isGit: boolean;
  branch?: string;
  gitStatus?: string;
  platform: string;
  date: string;
  mode?: "coding" | "security";
  compactCoding?: boolean;
  repoMap?: string;
  siblings?: string[];
  findings?: Finding[];
  skills?: Skill[];
  rules?: Rule[];
  activeSkills?: Skill[];
  representation?: RepresentationStyle;
  persona?: PersonaMode;
  personaVoice?: PersonaVoice;
}

export interface AgentOptions {
  inputImages?: Array<{ mimeType: string; data: string; offset: number }>;
  taskState?: import("./history").TaskState;
  onHistoryUpdate?: (messages: ChatMessage[]) => void;
  onTaskState?: (state: import("./history").TaskState) => void;
  /** Fired after each attack-mode ledger write (and when scope is armed), so the host can publish the campaign snapshot. */
  onSecurityState?: (state: import("./securityState").SecurityState) => void;
  onHistoryCheckpoint?: (checkpoint: import("./history").HistoryCheckpoint) => void;
  requestHistoryFallback?: import("./history").RequestHistoryFallback;
  onRequestHistoryFallback?: (fallback: import("./history").RequestHistoryFallback) => void;
  cwd?: string;
  model?: string;
  reasoningEffort?: string;
  apiKey?: string;
  baseURL?: string;
  isLocal?: boolean;
  maxSteps?: number;
  /** Bounded worker-agent policy. Omit to use the built-in safe defaults. */
  subagents?: SubagentOptions;
  /** Internal recursion guard for worker runs. */
  disableSubagents?: boolean;
  /** Internal worker tool restrictions. */
  toolAccess?: "readOnly" | "scopedWrite";
  allowedWritePaths?: string[];
  /** Cumulative input + output token budget for one run; cached input counts at 10%. Defaults to 300,000. */
  maxTotalTokens?: number;
  /** Reuse MCP server processes across runs; the host must call closeMcpConnections() before exiting. */
  persistentMcp?: boolean;
  promptCacheKey?: string;
  sessionId?: string;
  abortSignal?: AbortSignal;
  findings?: Finding[];
  onStepStart?: (stepNumber: number) => void;
  onRetry?: (info: { attempt: number; delayMs: number; error: string } | null) => void;
  onRouteChange?: (info: { route: string; failoverFrom?: string[] }) => void;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onToolCall?: (toolName: string, args: Record<string, unknown>, callId?: string) => void;
  onToolResult?: (toolName: string, result: ToolResult, callId?: string) => void;
  /** Tool result for an approved action that completed after the agent advanced. */
  onPermissionResult?: (toolName: string, result: ToolResult, callId?: string) => void;
  /** Runs only for actions classified as high impact; callers should deny if no user can decide. */
  onPermissionRequest?: (request: { id: string; tool: string; args: Record<string, unknown>; reason: string; cancel: () => void }) => Promise<"allow" | "deny">;
  onAskQuestions?: (questions: import("./questions").QuestionSpec[], signal?: AbortSignal) => Promise<Record<string, string>>;
  onRefusal?: (refusal: RefusalRecord) => void;
  onUsage?: (usage: TokenUsage) => void;
  /* Called when a step's streamed text turns out to be narration rather than the final answer. */
  onNarration?: (text: string) => void;
  verbose?: boolean;
  /** Full access bypasses all action approval prompts. */
  permissionMode?: PermissionMode;
  security?: { engagement: Engagement | null };
  /** When enabled, prepends refusal nullification master system prompt. */
  refusalMode?: boolean;
  refusalPrompt?: string;
  /** Steering inbox: fetches mid-run instructions from operator between step boundaries. */
  getSteeringMessages?: () => string[];
  onSteeringApplied?: (note: string) => void;
}

export type SubagentRole = "explore" | "review" | "implement";

export interface SubagentOptions {
  enabled?: boolean;
  /** Route roles or specific Matrix programs to provider model IDs (for example `claude/claude-sonnet`). */
  models?: Partial<Record<SubagentRole | string, string>>;
  maxParallel?: number;
  maxTasksPerRun?: number;
  maxTokensPerAgent?: number;
  maxTotalTokens?: number;
  maxStepsPerAgent?: number;
}

export interface AgentRunResult {
  text: string;
  steps: number;
  messages: ChatMessage[];
  usage: TokenUsage;
  stopReason?: AgentStopReason;
  findings?: Finding[];
  refusals?: RefusalRecord[];
  archetype?: string;
  artifactPath?: string;
  aborted?: boolean;
  error?: string;
  logPath?: string;
}
