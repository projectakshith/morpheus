import type { runAgent as RunAgent } from "../core/agent";
import type { AgentOptions, AgentRunResult, ChatMessage, PermissionMode, SubagentRole, ToolResult } from "../core/types";
import type { Thread } from "../core/thread";
import type { SessionData } from "../core/session";
import { canonicalizeTaskState, restoreSessionHistory, identifyMessages, type TaskState, type HistoryCheckpoint } from "../core/history";
import { generateSessionId } from "../core/session";
import { randomUUID } from "node:crypto";
import { PLACEHOLDER_TITLE, isTrivialPrompt, promptTitle, type TitleSource } from "../core/sessionTitle";
import { getGitInfo } from "../core/context";
import { isToolError } from "../utils/errors";
import { formatAgentError } from "../utils/agentErrors";
import { extractDiffRecord } from "../display/diffRecord";
import type { BatchEditDiff } from "../tools/edit";
import { accumulateUsage } from "../core/stats";
import { commandRegistry } from "../commands/registry";
import type { CommandContext } from "../commands/types";
import { applyEvent } from "../protocol/reducer";
import type { EventBody, MorpheusEvent, SessionSnapshot } from "../protocol/types";
import { savePreferredModel, savePreferredReasoningEffort } from "../core/userSettings";
import { loadEngagement } from "../core/engagement";
import { loadSecuritySnapshot } from "../security/campaign/snapshot";
import { backgroundTasks } from "../core/backgroundTasks";
import { deactivateSecuritySession, getSecuritySession, setSecuritySession, type SecuritySessionState } from "../core/securitySession";
import { validateAnswers, type QuestionSpec } from "../core/questions";
import { acquireClosedLid, setupClosedLid, uninstallClosedLid, closedLidStatus, type PowerLease } from "../autopilot/closedLid";
import { executeAutopilot, DEFAULT_AUTOPILOT_POLICY } from "../autopilot/runner";
import { appendSessionJournalEntry, loadWorkJournal, saveWorkJournal, toSessionJournalEntry } from "../core/sessionJournal";
import { mergeWorkJournals, normalizeWorkJournal, workJournalAccepted } from "../core/history";

const REPLAY_BUFFER_SIZE = 20_000;

function inferLegacySecurityMode(threads: Thread[] = []): SecuritySessionState {
  let active = false;
  for (const thread of [...threads].sort((a, b) => a.index - b.index)) {
    if (/^\s*\/(?:attack|engage)(?:\s|$)/i.test(thread.prompt)) active = true;
    else if (/^\s*\/(?:normal|coding)(?:\s|$)/i.test(thread.prompt)) active = false;
  }
  return { active };
}

export interface SessionHostDeps {
  runAgent: typeof RunAgent;
  persist: (data: SessionData) => Promise<void>;
  baseURL: string;
  isLocal: boolean;
  maxSteps?: number;
  verbose?: boolean;
  subagentModels?: () => Partial<Record<SubagentRole, string>>;
  permissionMode?: () => PermissionMode;
  reasoningEffort?: () => string | undefined;
  generateTitle?: (model: string, prompt: string, response: string) => Promise<string | null>;
  checkAuth?: (model: string, baseURL: string) => Promise<string | null>;
  sessions?: {
    create(from: SessionHost): SessionHost;
    open(id: string): Promise<SessionHost | null>;
  };
  onUnobservedEvent?: (event: MorpheusEvent, snapshot: SessionSnapshot) => void;
  autopilotPower?: {
    acquire(onLost: (reason: string) => void): Promise<PowerLease>;
    setup(): Promise<string>;
    status(): Promise<string>;
  };
}

export type CommandUi = Partial<Pick<CommandContext, "openModal" | "closeModal" | "setIsModelSelectorOpen" | "setPromptHistory">>;

export type SubscribeResult = { snapshot: SessionSnapshot } | { events: MorpheusEvent[] };

let idCounter = 0;
function promptWithImageLabels(prompt: string, images?: Array<{ offset: number }>): string {
  if (!images?.length) return prompt;
  let rendered = prompt;
  const ordered = [...images].sort((a, b) => b.offset - a.offset);
  ordered.forEach((image, index) => {
    const offset = Math.max(0, Math.min(rendered.length, image.offset));
    rendered = `${rendered.slice(0, offset)} [image ${images.length - index}] ${rendered.slice(offset)}`;
  });
  return rendered;
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${(idCounter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export class SessionHost {
  private state: SessionSnapshot;
  private readonly promptCacheKey: string;
  private history: ChatMessage[];
  private taskState: TaskState;
  private historyCheckpoint?: HistoryCheckpoint;
  private requestHistoryFallback?: import("../core/history").RequestHistoryFallback;
  private securityMode: SecuritySessionState;
  private refusalMode = false;
  private titleSource: TitleSource;
  private log: MorpheusEvent[] = [];
  private listeners = new Set<(event: MorpheusEvent) => void>();
  private queue: { threadId: string; prompt: string; images?: Array<{ mimeType: string; data: string; offset: number }>; auto?: boolean }[] = [];
  /** Budget/step continuations already spent on the current objective. */
  private autoContinuations = 0;
  private static readonly MAX_AUTO_CONTINUATIONS = 6;
  private static readonly MAX_GENERAL_AUTO_CONTINUATIONS = 3;
  private abortController: AbortController | null = null;
  private running = false;
  private titleAttempted = false;
  private disposed = false;
  private permissionWaiters = new Map<string, (decision: "allow" | "deny") => void>();
  private permissionCancels = new Map<string, () => void>();
  private permissionHistoryUpdates: ChatMessage[] = [];
  private questionWaiters = new Map<string, { questions: QuestionSpec[]; resolve: (answers: Record<string, string>) => void; reject: (reason: Error) => void }>();
  private persistQueue: Promise<void> = Promise.resolve();
  private journalQueue: Promise<void> = Promise.resolve();
  private journalFailure: string | null = null;
  private steeringQueue: string[] = [];
  private powerLease: PowerLease | null = null;
  private powerRelease: Promise<void> = Promise.resolve();
  private autopilotChanging = false;
  private powerGeneration = 0;
  private autopilotDeadline?: ReturnType<typeof setTimeout>;

  constructor(
    private deps: SessionHostDeps,
    init: { cwd: string; model: string; effort?: string; data?: SessionData }
  ) {
    const data = init.data;
    const now = Date.now();
    this.promptCacheKey = data?.promptCacheKey ?? randomUUID();
    this.state = {
      id: data?.id ?? generateSessionId(),
      title: data?.title || PLACEHOLDER_TITLE,
      cwd: data?.cwd || init.cwd,
      model: data?.model || init.model,
      effort: data?.effort ?? init.effort ?? deps.reasoningEffort?.(),
      createdAt: data?.createdAt ?? now,
      updatedAt: data?.updatedAt ?? now,
      status: "idle",
      queued: 0,
      threads: (data?.threads ?? []).map((t) => {
        const hasRunningStep = t.steps.some((s) => s.isRunning);
        const needsStatusReset = t.status === "running" || t.status === "queued";
        if (!needsStatusReset && !hasRunningStep && !t.isStreaming) return t;
        const endAt = t.durationMs ? t.startTime + t.durationMs : data?.updatedAt ?? now;
        return {
          ...t,
          ...(needsStatusReset ? { status: "aborted" as const } : {}),
          isStreaming: false,
          steps: hasRunningStep
            ? t.steps.map((s) =>
                s.isRunning
                  ? {
                      ...s,
                      isRunning: false,
                      durationMs: s.durationMs ?? (s.startTime ? Math.max(0, endAt - s.startTime) : undefined),
                    }
                  : s
              )
            : t.steps,
        };
      }),
      fileEdits: data?.fileEdits ?? [],
      findings: data?.findings ?? [],
      usage: data?.tokenUsage,
      workspace: getGitInfo(data?.taskState?.workspace ?? data?.cwd ?? init.cwd),
      seq: data?.eventSeq ?? 0,
      durability: { status: "saved", durableRevision: data?.eventSeq ?? 0 },
    };
    this.history = restoreSessionHistory(data?.history ?? [], data?.threads ?? []);
    this.taskState = canonicalizeTaskState(data?.taskState ?? { constraints: [], nextSteps: [], evidenceIds: [], updatedAt: now });
    void loadWorkJournal(this.state.id).then(durable => {
      if (!durable || this.disposed) return;
      const merged = mergeWorkJournals(this.taskState.workJournal, durable);
      this.taskState = { ...this.taskState, workJournal: merged, updatedAt: Math.max(this.taskState.updatedAt, merged.updatedAt) };
      void this.persist();
    }).catch(() => {});
    this.historyCheckpoint = data?.historyCheckpoint;
    this.requestHistoryFallback = data?.requestHistoryFallback;
    this.securityMode = data?.securityMode ?? inferLegacySecurityMode(data?.threads);
    this.refusalMode = Boolean(data?.refusalMode || this.securityMode.refusalMode);
    this.titleSource = data?.titleSource ?? (data?.title && data.title !== PLACEHOLDER_TITLE ? "generated" : "placeholder");
  }

  get id(): string {
    return this.state.id;
  }

  get isRunning(): boolean {
    return this.running;
  }

  getSecurityMode(): SecuritySessionState {
    return { ...this.securityMode };
  }

  restoreSecurityMode(): void {
    deactivateSecuritySession();
    if (this.securityMode.active) setSecuritySession(this.securityMode);
    if (this.refusalMode) setSecuritySession({ refusalMode: true });
  }

  snapshot(): SessionSnapshot {
    return this.state;
  }

  subscribe(listener: (event: MorpheusEvent) => void, afterSeq?: number): { result: SubscribeResult; unsubscribe: () => void } {
    this.listeners.add(listener);
    const unsubscribe = () => this.listeners.delete(listener);
    const oldest = this.log[0]?.seq ?? this.state.seq + 1;
    if (afterSeq !== undefined && afterSeq <= this.state.seq && afterSeq >= oldest - 1) {
      return { result: { events: this.log.filter((e) => e.seq > afterSeq) }, unsubscribe };
    }
    return { result: { snapshot: this.state }, unsubscribe };
  }

  startTurn(prompt: string, images?: Array<{ mimeType: string; data: string; offset: number }>): { threadId: string; queued: boolean } {
    this.autoContinuations = 0;
    return this.enqueueTurn(prompt, images, false);
  }

  private enqueueTurn(
    prompt: string,
    images?: Array<{ mimeType: string; data: string; offset: number }>,
    auto = false,
  ): { threadId: string; queued: boolean } {
    const threadId = uid("thread");
    if (this.running) {
      this.queue.push({ threadId, prompt, images, auto });
      this.emit({ type: "turn.queued", threadId, index: this.state.threads.length + 1, prompt: promptWithImageLabels(prompt, images) });
      this.emit({ type: "status", status: "running", queued: this.queue.length });
      return { threadId, queued: true };
    }
    void this.runTurn(threadId, prompt, images);
    return { threadId, queued: false };
  }

  clearQueue(): void {
    const cleared = this.queue;
    this.queue = [];
    for (const item of cleared) {
      this.emit({ type: "turn.finished", threadId: item.threadId, outcome: "aborted", response: "*Cancelled from queue.*" });
    }
    if (cleared.length > 0) this.emit({ type: "status", status: this.state.status, queued: 0 });
  }

  abort(): void {
    this.clearQueue();
    if (this.running) this.abortController?.abort();
    for (const cancel of this.permissionCancels.values()) cancel();
    for (const [requestId, resolve] of this.permissionWaiters) {
      resolve("deny");
      this.emit({ type: "permission.resolved", requestId, decision: "deny" });
    }
    this.permissionWaiters.clear();
    this.permissionCancels.clear();
    for (const [requestId, waiter] of this.questionWaiters) {
      waiter.reject(new Error("question flow cancelled"));
      this.emit({ type: "questions.resolved", requestId });
    }
    this.questionWaiters.clear();
    if (this.running) {
      this.emit({ type: "status", status: "aborted", queued: 0 });
    }
    void this.disableAutopilot().catch(() => {});
  }

  async setAutopilot(enabled: boolean): Promise<void> {
    if (!enabled) { this.abort(); await this.powerRelease; return; }
    if (this.state.autopilot && this.powerLease) return;
    if (this.autopilotChanging) throw new Error("Autopilot is already being configured");
    if (this.running) throw new Error("Stop the current task before enabling autopilot");
    this.autopilotChanging = true;
    const generation = ++this.powerGeneration;
    try {
      await this.powerRelease;
      const acquire = this.deps.autopilotPower?.acquire ?? acquireClosedLid;
      const lease = await acquire((reason) => {
        this.abort();
        this.writeThreads((threads) => [...threads, {
          id: uid("power"), index: threads.length + 1, prompt: "Autopilot power protection lost",
          response: `Autopilot stopped: ${reason}`, status: "error", isExpanded: false, steps: [], stepCount: 0, startTime: Date.now(),
        }]);
      });
      if (this.disposed || generation !== this.powerGeneration) { await lease.release(); throw new Error("Autopilot activation was cancelled"); }
      this.powerLease = lease;
      this.emit({ type: "session.updated", autopilot: true, closedLidReady: true });
      this.autopilotDeadline = setTimeout(() => this.abort(), 8 * 3_600_000);
      this.autopilotDeadline.unref();
    } finally { this.autopilotChanging = false; }
  }

  private disableAutopilot(): Promise<void> {
    this.powerGeneration++;
    if (this.autopilotDeadline) clearTimeout(this.autopilotDeadline);
    this.autopilotDeadline = undefined;
    if (this.state.autopilot || this.state.closedLidReady) this.emit({ type: "session.updated", autopilot: false, closedLidReady: false });
    const lease = this.powerLease;
    this.powerLease = null;
    if (lease) this.powerRelease = lease.release().catch((error) => {
      // The native watchdog restores sleep after the 45-second lease expires.
      this.writeThreads((threads) => [...threads, {
        id: uid("power"), index: threads.length + 1, prompt: "Autopilot sleep restoration",
        response: `Power helper did not acknowledge release. Its watchdog restores the previous setting when the lease expires (within 45 seconds). ${String(error)}`,
        status: "error", isExpanded: false, steps: [], stepCount: 0, startTime: Date.now(),
      }]);
    });
    return this.powerRelease;
  }

  steer(instruction: string): boolean {
    if (!this.running) return false;
    this.steeringQueue.push(instruction);
    return true;
  }

  rename(title: string): void {
    this.titleSource = "manual";
    this.emit({ type: "session.updated", title });
    void this.persist();
  }

  setModel(model: string): void {
    this.emit({ type: "session.updated", model });
    void savePreferredModel(model).catch(() => {});
    void this.persist();
  }

  setEffort(effort: string): void {
    this.emit({ type: "session.updated", effort });
    void savePreferredReasoningEffort(effort).catch(() => {});
    void this.persist();
  }

  setMaxSteps(maxSteps: number | null): void {
    this.emit({ type: "session.updated", maxSteps: maxSteps && maxSteps > 0 ? Math.floor(maxSteps) : null });
  }

  refreshWorkspace(): void {
    const next = getGitInfo(this.taskState.workspace ?? this.state.cwd);
    const cur = this.state.workspace;
    if (next.isGit !== cur.isGit || next.branch !== cur.branch || next.gitStatus !== cur.gitStatus) {
      this.emit({ type: "workspace", workspace: next });
    }
  }

  async runCommand(text: string, ui: CommandUi = {}): Promise<boolean> {
    let target: SessionHost = this;
    const switchTo = (next: SessionHost) => {
      if (next === target) return;
      target.emit({ type: "session.switched", to: next.id });
      target = next;
    };
    const ctx: CommandContext = {
      taskText: text,
      baseURL: this.deps.baseURL,
      currentModel: this.state.model,
      recentResearchPrompt: this.state.threads.at(-1)?.prompt,
      setCurrentModel: (model) => target.setModel(model),
      currentEffort: this.state.effort ?? this.deps.reasoningEffort?.(),
      setCurrentEffort: (effort) => target.setEffort(effort),
      setIsModelSelectorOpen: (open) => {
        if (open) target.emit({ type: "ui.request", modal: "model" });
      },
      setThreads: (action) => target.writeThreads(action),
      setPromptHistory: () => {},
      setHistory: (action) => {
        const next = typeof action === "function" ? action(target.history) : action;
        target.history = next;
        void target.persist();
      },
      cwd: this.taskState.workspace ?? this.state.cwd,
      threadsCount: this.state.threads.length,
      sessionId: this.id,
      sessionTitle: this.state.title,
      setSessionTitle: (title) => target.rename(title),
      usage: this.state.usage,
      loadSessionById: async (id) => {
        const next = await this.deps.sessions?.open(id);
        if (!next) return false;
        switchTo(next);
        return true;
      },
      resetSession: () => {
        const next = this.deps.sessions?.create(target);
        if (next) {
          deactivateSecuritySession();
          switchTo(next);
        }
      },
      abort: () => target.abort(),
      getQueue: () => target.queue.map((q) => q.prompt),
      clearQueue: () => target.clearQueue(),
      isAgentRunning: this.running,
      steer: (instruction: string) => target.steer(instruction),
      refusalMode: target.refusalMode,
      setRefusalMode: (enabled) => {
        target.refusalMode = enabled;
        setSecuritySession({ refusalMode: enabled });
        target.securityMode = { ...getSecuritySession(), refusalMode: enabled };
        void target.persist();
      },
      startTurn: (prompt) => {
        target.startTurn(prompt);
      },
      setTaskObjective: (objective, nextSteps = []) => {
        target.taskState = canonicalizeTaskState({
          ...target.taskState,
          objective,
          nextSteps,
          updatedAt: Date.now(),
        });
        void target.persist();
      },
      autopilot: {
        enabled: Boolean(this.state.autopilot),
        permissionMode: this.deps.permissionMode?.() ?? "guarded",
        closedLidReady: Boolean(this.state.closedLidReady),
        setEnabled: (enabled) => target.setAutopilot(enabled),
        setup: this.deps.autopilotPower?.setup ?? setupClosedLid,
        uninstall: uninstallClosedLid,
        powerStatus: this.deps.autopilotPower?.status ?? closedLidStatus,
        startGoal: (goal) => { target.startTurn(goal); },
      },
      ...ui,
    };
    const wasSecurityActive = target.securityMode.active;
    const handled = await commandRegistry.dispatch(text, ctx);
    if (handled) {
      target.securityMode = { ...getSecuritySession() };
      target.refreshWorkspace();
      void target.persist();
      // Publish when entering, updating or leaving attack mode; keep coding commands quiet.
      if (wasSecurityActive || target.securityMode.active) void target.emitSecurityState();
    }
    return handled;
  }

  writeThreads(action: Thread[] | ((prev: Thread[]) => Thread[])): void {
    const prev = this.state.threads;
    const next = typeof action === "function" ? action(prev) : action;
    const nextIds = new Set(next.map((t) => t.id));
    for (const t of prev) {
      if (!nextIds.has(t.id)) this.emit({ type: "thread.removed", threadId: t.id });
    }
    const prevById = new Map(prev.map((t) => [t.id, t]));
    for (const t of next) {
      if (prevById.get(t.id) !== t) this.emit({ type: "thread.upserted", thread: t });
    }
  }

  async shutdown(): Promise<void> {
    this.abort();
    while (this.running) await new Promise((r) => setTimeout(r, 20));
    await this.disableAutopilot();
    await this.persist();
    await this.flushJournal();
  }

  dispose(): void {
    this.disposed = true;
    this.abort();
    backgroundTasks.killSession(this.state.id);
    this.listeners.clear();
  }

  /**
   * Publish the campaign snapshot so the HUD shows the recorded stage, gate
   * checklist, blockers and checkpoints instead of guessing progress from tool
   * names. Cheap no-op outside attack mode or when no scope is armed.
   */
  private async emitSecurityState(): Promise<void> {
    const session = getSecuritySession();
    if (!session.active) {
      if (!this.disposed) this.emit({ type: "security.state", snapshot: null });
      return;
    }
    const cwd = this.taskState.workspace ?? this.state.cwd;
    try {
      const snapshot = await loadSecuritySnapshot(cwd, { engagementId: session.engagementId });
      if (this.disposed) return;
      this.emit({ type: "security.state", snapshot });
    } catch {
      // Keep the last snapshot; a failed read must never break the turn.
    }
  }

  private emit(body: EventBody): void {
    const event = { ...body, seq: this.state.seq + 1, sessionId: this.state.id, ts: Date.now() } as MorpheusEvent;
    this.state = applyEvent(this.state, event);
    const journalEntry = toSessionJournalEntry(event);
    if (journalEntry) {
      this.journalQueue = this.journalQueue.then(() => appendSessionJournalEntry(journalEntry)).catch((error: unknown) => {
        this.journalFailure = error instanceof Error ? error.message : String(error);
      });
    }
    this.log.push(event);
    if (this.log.length > REPLAY_BUFFER_SIZE) this.log.splice(0, this.log.length - REPLAY_BUFFER_SIZE);
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
    if (this.listeners.size === 0) {
      try {
        this.deps.onUnobservedEvent?.(event, this.state);
      } catch {
      }
    }
    if (event.type === "turn.queued" || event.type === "turn.started" ||
        event.type === "tool.finished" || event.type === "turn.finished") {
      void this.persist();
    }
  }

  private persist(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.persistQueue = this.persistQueue.catch(() => {}).then(async () => {
      if (this.disposed) return;
      this.setDurability({ status: "saving", durableRevision: this.state.durability?.durableRevision ?? 0 });
      const s = this.state;
      if (this.taskState.workJournal) {
        const durable = await saveWorkJournal(s.id, this.taskState.workJournal);
        this.taskState = { ...this.taskState, workJournal: mergeWorkJournals(this.taskState.workJournal, durable) };
      }
      await this.deps.persist({
        id: s.id,
        promptCacheKey: this.promptCacheKey,
        title: s.title,
        titleSource: this.titleSource,
        cwd: s.cwd,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        model: s.model,
        effort: s.effort,
        threads: s.threads,
        history: this.history,
        taskState: this.taskState,
        historyCheckpoint: this.historyCheckpoint,
        requestHistoryFallback: this.requestHistoryFallback,
        securityMode: this.securityMode,
        refusalMode: this.refusalMode,
        findings: s.findings,
        fileEdits: s.fileEdits,
        tokenUsage: s.usage,
        eventSeq: s.seq,
      });
      this.setDurability({ status: this.journalFailure ? "unsaved" : "saved", durableRevision: s.seq, ...(this.journalFailure ? { error: `Lifecycle journal write failed: ${this.journalFailure}` } : {}) });
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.setDurability({ status: "unsaved", durableRevision: this.state.durability?.durableRevision ?? 0, error: `Session snapshot write failed: ${message}` });
    });
    return this.persistQueue;
  }

  private setDurability(durability: NonNullable<SessionSnapshot["durability"]>): void {
    const current = this.state.durability;
    if (current?.status === durability.status && current.durableRevision === durability.durableRevision && current.error === durability.error) return;
    this.emit({ type: "session.durability", durability });
  }

  private async flushJournal(): Promise<void> {
    await this.journalQueue;
    if (this.journalFailure) {
      this.setDurability({
        status: "unsaved",
        durableRevision: this.state.durability?.durableRevision ?? 0,
        error: `Lifecycle journal write failed: ${this.journalFailure}`,
      });
      this.journalFailure = null;
    }
  }

  private async runTurn(threadId: string, prompt: string, images?: Array<{ mimeType: string; data: string; offset: number }>): Promise<void> {
    this.running = true;
    const model = this.state.model;
    const abortController = new AbortController();
    this.abortController = abortController;

    if (this.titleSource === "placeholder") {
      const instant = promptTitle(prompt);
      if (instant) {
        this.titleSource = "prompt";
        this.emit({ type: "session.updated", title: instant });
      }
    }

    this.emit({ type: "turn.started", threadId, index: this.indexFor(threadId), prompt: promptWithImageLabels(prompt, images), model });
    this.emit({ type: "status", status: "running", queued: this.queue.length });
    if (getSecuritySession().active) void this.emitSecurityState();

    const authProblem = await this.deps.checkAuth?.(model, this.deps.baseURL);
    if (authProblem) {
      this.emit({ type: "turn.finished", threadId, outcome: "error", response: authProblem });
      this.abortController = null;
      this.running = false;
      await this.disableAutopilot();
      await this.persist();
      this.drainQueue("idle");
      return;
    }

    let thinkingId: string | null = null;
    let result: AgentRunResult | undefined;
    const endThinking = () => {
      if (!thinkingId) return;
      this.emit({ type: "thinking.ended", threadId, stepId: thinkingId });
      thinkingId = null;
    };
    const startThinking = () => {
      thinkingId = uid("think");
      this.emit({ type: "thinking.started", threadId, stepId: thinkingId });
      return thinkingId;
    };
    const activeTools = new Map<string, { stepId: string; args: Record<string, unknown>; startedAt: number }>();
    const finishTool = (name: string, res: ToolResult, callId?: string, late = false) => {
      const key = callId || name;
      const tool = activeTools.get(key);
      activeTools.delete(key);
      if (late && callId) this.permissionCancels.delete(callId);
      if (!tool) return;
      const isError = isToolError(res.output, res.metadata?.isError as boolean | undefined);
      this.emit({ type: "tool.finished", threadId, stepId: tool.stepId, callId, output: res.output, isError, name, durationMs: Math.max(0, Date.now() - tool.startedAt), outputBytes: Buffer.byteLength(res.output, "utf8") });
      const batchDiffs = name === "edit_files" ? res.metadata?.batchEditDiffs as BatchEditDiff[] | undefined : undefined;
      const records = batchDiffs
        ? batchDiffs.map(diff => extractDiffRecord("edit_file", { filePath: diff.filePath }, diff.output))
        : [isError ? null : extractDiffRecord(name, tool.args, res.output)];
      for (const record of records) {
        if (record) this.emit({ type: "file.edited", record });
      }
      if (late) {
        const update: ChatMessage = {
          role: "assistant",
          content: `[Approval update for ${name}: ${isError ? "denied, cancelled, or failed" : "approved and executed"}. Result: ${res.output}]`,
        };
        if (this.running) this.permissionHistoryUpdates.push(update);
        else this.history.push(update);
        this.refreshWorkspace();
        void this.persist();
      }
    };

    let outcome: "completed" | "aborted" | "error" | "refused" = "completed";
    const securitySession = getSecuritySession();
    const securityActive = securitySession.active;
    const savedScope = securityActive && securitySession.engagementId
      ? await loadEngagement(this.taskState.workspace ?? this.state.cwd)
      : null;
    // A bare /attack is pending scope, not permission to inherit the workspace's old target.
    const securityScope = savedScope?.id === securitySession.engagementId ? savedScope : null;
    try {
      const agentOptions: AgentOptions = {
        taskState: this.taskState,
        onTaskState: state => { this.taskState = state; void this.persist(); },
        onSecurityState: () => { void this.emitSecurityState(); },
        onHistoryCheckpoint: checkpoint => { this.historyCheckpoint = checkpoint; },
        requestHistoryFallback: this.requestHistoryFallback,
        onRequestHistoryFallback: fallback => {
          this.requestHistoryFallback = fallback;
          void this.persist();
        },
        onHistoryUpdate: messages => { this.history = messages; void this.persist(); },
        cwd: this.taskState.workspace ?? this.state.cwd,
        model,
        reasoningEffort: this.state.effort ?? this.deps.reasoningEffort?.(),
        promptCacheKey: this.promptCacheKey,
        baseURL: this.deps.baseURL,
        isLocal: this.deps.isLocal,
        verbose: this.deps.verbose,
        maxSteps: this.state.maxSteps ?? this.deps.maxSteps,
        abortSignal: abortController.signal,
        subagents: { models: this.deps.subagentModels?.() },
        permissionMode: this.deps.permissionMode?.(),
        persistentMcp: true,
        sessionId: this.state.id,
        findings: this.state.findings,
        security: securityActive ? { engagement: securityScope } : undefined,
        refusalMode: this.refusalMode || getSecuritySession().refusalMode,
        getSteeringMessages: () => this.steeringQueue.splice(0, this.steeringQueue.length),
        onAskQuestions: (questions, signal) => new Promise((resolve, reject) => {
          if (signal?.aborted || this.disposed) { reject(new Error("question flow cancelled")); return; }
          const requestId = uid("question");
          const cancel = () => {
            if (!this.questionWaiters.delete(requestId)) return;
            this.emit({ type: "questions.resolved", requestId });
            reject(new Error("question flow cancelled"));
          };
          signal?.addEventListener("abort", cancel, { once: true });
          this.questionWaiters.set(requestId, { questions, resolve: (answers) => {
            signal?.removeEventListener("abort", cancel);
            resolve(answers);
          }, reject: (error) => {
            signal?.removeEventListener("abort", cancel);
            reject(error);
          } });
          this.emit({ type: "questions.requested", requestId, questions });
        }),
        onPermissionRequest: (request) => new Promise((resolve) => {
          this.permissionWaiters.set(request.id, resolve);
          this.permissionCancels.set(request.id, request.cancel);
          this.emit({ type: "permission.requested", threadId, requestId: request.id, tool: request.tool, args: request.args, reason: request.reason });
          const timeout = setTimeout(() => this.resolvePermission(request.id, "deny"), 5 * 60_000);
          timeout.unref?.();
        }),
        onStepStart: (step) => {
          this.emit({ type: "step.started", threadId, step });
          if (!thinkingId) startThinking();
        },
        onRetry: (info) => {
          if (info) endThinking();
          this.emit({
            type: "turn.retry",
            threadId,
            retryState: info ? { attempt: info.attempt, retryAt: Date.now() + info.delayMs, error: info.error } : null,
          });
        },
        onRouteChange: ({ route, failoverFrom }) => {
          this.emit({ type: "turn.route", threadId, route, ...(failoverFrom?.length ? { failoverFrom } : {}) });
          if (failoverFrom && failoverFrom.length > 0) {
            this.emit({
              type: "narration",
              threadId,
              stepId: uid("note"),
              text: `[route failover] ${failoverFrom.join(", ")} -> ${route}`,
            });
          }
        },
        onReasoningDelta: (delta) => {
          const stepId = thinkingId ?? startThinking();
          this.emit({ type: "reasoning.delta", threadId, stepId, delta });
        },
        onTextDelta: (delta) => {
          endThinking();
          this.emit({ type: "text.delta", threadId, delta });
        },
        onNarration: (text) => {
          this.emit({ type: "narration", threadId, stepId: uid("note"), text });
        },
        onToolCall: (name, args, callId) => {
          endThinking();
          const stepId = uid("tool");
          activeTools.set(callId || name, { stepId, args, startedAt: Date.now() });
          this.emit({ type: "tool.started", threadId, stepId, callId, name, args });
        },
        onToolResult: (name, res, callId) => finishTool(name, res, callId),
        onPermissionResult: (name, res, callId) => finishTool(name, res, callId, true),
        onRefusal: (refusal) => this.emit({ type: "refusal", threadId, refusal }),
      };
      if (this.state.autopilot) {
        const progress = await executeAutopilot(prompt, agentOptions, {
          ...DEFAULT_AUTOPILOT_POLICY,
          maxSteps: this.state.maxSteps ?? this.deps.maxSteps ?? DEFAULT_AUTOPILOT_POLICY.maxSteps,
        }, {
          runAgent: this.deps.runAgent,
          history: this.history,
          checkpoint: async (checkpoint) => {
            this.history = checkpoint.history;
            await this.persist();
          },
        });
        result = {
          text: progress.status === "needs_attention"
            ? `${progress.response || "Autopilot made no final summary."}\n\nNeeds attention: ${progress.reason ?? "The task needs operator input."}`
            : progress.response,
          messages: progress.history,
          steps: this.state.threads.find((thread) => thread.id === threadId)?.stepCount ?? 0,
          usage: progress.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          aborted: progress.status === "stopped",
          findings: progress.findings,
          error: ["completed", "stopped", "needs_attention"].includes(progress.status) ? undefined : `Autopilot ${progress.status}: ${progress.reason ?? "See saved progress"}`,
          stopReason: progress.status === "completed" ? "completed" : progress.status === "stopped" ? "aborted" : "error",
        };
      } else result = await this.deps.runAgent(prompt, this.history, { ...agentOptions, inputImages: images });

      endThinking();
      this.securityMode = { ...getSecuritySession() };
      await this.emitSecurityState();
      this.history = identifyMessages(result.messages);
      if (result.findings && result.findings !== this.state.findings) {
        this.emit({ type: "findings", findings: result.findings });
      }
      if (result.usage) {
        this.emit({ type: "usage", usage: accumulateUsage(this.state.usage, result.usage, model) });
      }

      const partial = this.threadResponse(threadId);
      outcome = result.error || result.stopReason === "error"
        ? "error"
        : result.aborted
          ? "aborted"
          : result.stopReason === "refused"
            ? "refused"
            : "completed";
      const response = result.error
        ? `${partial ? `${partial}\n\n` : ""}${formatAgentError(result.error, this.deps.baseURL)}`
        : result.aborted
          ? partial || "*Task stopped.*"
          : result.text || partial || "*Model produced no output.*";
      this.emit({ type: "turn.finished", threadId, outcome, response, stopReason: result.stopReason });

      if (outcome === "completed") this.maybeGenerateTitle(model, prompt, result.text);
    } catch (err) {
      endThinking();
      outcome = "error";
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ type: "turn.finished", threadId, outcome, response: formatAgentError(msg, this.deps.baseURL) });
    } finally {
      this.abortController = null;
      this.running = false;
      if (this.permissionHistoryUpdates.length > 0) {
        this.history.push(...this.permissionHistoryUpdates);
        this.permissionHistoryUpdates = [];
      }
    }

    this.refreshWorkspace();
    // Autopilot covers the current goal and queued work, then restores normal sleep.
    if (this.queue.length === 0) await this.disableAutopilot();
    await this.persist();
    await this.flushJournal();
    if (this.shouldAutoContinue(result?.stopReason)) {
      this.autoContinuations++;
      this.enqueueTurn(
        [
          "Continue the same objective from exactly where you stopped.",
          "Do not restate what is already established, do not re-scan what you already mapped, and do not summarize instead of acting.",
          "Take the next highest-value in-scope action and keep the ledger current.",
        ].join(" "),
        undefined,
        true,
      );
      this.emit({
        type: "turn.queued",
        threadId: uid("thread"),
        index: this.state.threads.length + 1,
        prompt: `[auto-continue ${this.autoContinuations}/${this.securityMode.active || this.state.autopilot ? SessionHost.MAX_AUTO_CONTINUATIONS : SessionHost.MAX_GENERAL_AUTO_CONTINUATIONS}]`,
      });
    }
    this.drainQueue(outcome === "completed" || outcome === "refused" ? "idle" : outcome);
  }

  /**
   * A resource ceiling is a checkpoint, not an answer. This applies to ordinary
   * coding work as much as to attack mode: stopping at the budget and waiting for
   * the operator to type "continue" is the behaviour this removes.
   */
  private shouldAutoContinue(stopReason: string | undefined): boolean {
    if (!stopReason) return false;
    const engaged = this.securityMode.active || Boolean(this.state.autopilot);
    if (!engaged) return false;
    const eligible = ["token_budget", "step_limit", "loop_guard"] as const;
    if (!(eligible as readonly string[]).includes(stopReason)) return false;
    return this.autoContinuations < SessionHost.MAX_AUTO_CONTINUATIONS;
  }

  resolveQuestions(requestId: string, answers: Record<string, string> | null): boolean {
    const waiter = this.questionWaiters.get(requestId);
    if (!waiter) return false;
    const verified = answers === null ? null : validateAnswers(waiter.questions, answers);
    this.questionWaiters.delete(requestId);
    this.emit({ type: "questions.resolved", requestId });
    if (verified) waiter.resolve(verified);
    else waiter.reject(new Error("question flow cancelled"));
    return true;
  }

  resolvePermission(requestId: string, decision: "allow" | "deny"): boolean {
    const resolve = this.permissionWaiters.get(requestId);
    if (!resolve) return false;
    this.permissionWaiters.delete(requestId);
    if (decision === "deny") {
      this.permissionCancels.get(requestId)?.();
      this.permissionCancels.delete(requestId);
    }
    resolve(decision);
    this.emit({ type: "permission.resolved", requestId, decision });
    return true;
  }

  private drainQueue(finalStatus: "idle" | "aborted" | "error"): void {
    const next = this.queue.shift();
    if (next) {
      void this.runTurn(next.threadId, next.prompt, next.images);
    } else {
      this.emit({ type: "status", status: finalStatus, queued: 0 });
    }
  }

  private indexFor(threadId: string): number {
    const existing = this.state.threads.find((t) => t.id === threadId);
    return existing?.index ?? this.state.threads.length + 1;
  }

  private threadResponse(threadId: string): string {
    return this.state.threads.find((t) => t.id === threadId)?.response ?? "";
  }

  private maybeGenerateTitle(model: string, prompt: string, response: string): void {
    const generate = this.deps.generateTitle;
    if (!generate || this.titleAttempted || this.titleSource === "generated" || this.titleSource === "manual") return;
    if (isTrivialPrompt(prompt) || !response.trim()) return;
    this.titleAttempted = true;
    generate(model, prompt, response).then((title) => {
      if (!title || this.titleSource === "manual") return;
      this.titleSource = "generated";
      this.emit({ type: "session.updated", title });
      void this.persist();
    });
  }
}
