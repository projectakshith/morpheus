import React, { useState, useRef, useEffect, useCallback, useMemo, type MutableRefObject } from "react";
import { runAgent } from "../../core/agent";
import type { PermissionMode, SubagentRole } from "../../core/types";
import type { Thread } from "../../core/thread";
import { checkProviderAuth } from "../../core/providerAuth";
import { generateSessionTitle } from "../../core/sessionTitle";
import { loadSession, loadLatestSession, saveSession } from "../../core/session";
import { Operator } from "../../provider/operator";
import { SessionHost, type SessionHostDeps } from "../../server/sessionHost";
import { deactivateSecuritySession } from "../../core/securitySession";
import { loadPreferredModel } from "../../core/userSettings";
import type { QuestionSpec } from "../../core/questions";
import type { MorpheusEvent, SessionSnapshot } from "../../protocol/types";

export interface AgentRunnerOptions {
  currentModel: string;
  setCurrentModel: (model: string) => void;
  currentEffort?: string;
  setCurrentEffort?: (effort: string) => void;
  setIsModelSelectorOpen: (open: boolean) => void;
  baseURL?: string;
  isLocal?: boolean;
  isVerbose?: boolean;
  maxSteps?: number;
  subagentModels?: Partial<Record<SubagentRole, string>>;
  permissionMode?: PermissionMode;
  initialTask?: string;
  resumeSessionId?: string | boolean;
  isUserScrolledRef: MutableRefObject<boolean>;
  setScrollOffset: React.Dispatch<React.SetStateAction<number>>;
  isRightUserScrolledRef: MutableRefObject<boolean>;
  setRightScrollTop: React.Dispatch<React.SetStateAction<number>>;
  setPromptHistory: React.Dispatch<React.SetStateAction<string[]>>;
  openModal?: (modal: "model" | "session" | "settings" | "diff" | "neo" | "usage" | "programs" | "diagram" | "thinking") => void;
  closeModal?: () => void;
}

const LIVE_EVENTS = new Set<MorpheusEvent["type"]>(["step.started", "reasoning.delta", "tool.started", "tool.finished", "text.delta"]);

export function useAgentRunner({
  currentModel,
  setCurrentModel,
  currentEffort,
  setCurrentEffort,
  setIsModelSelectorOpen,
  baseURL = "http://127.0.0.1:8787/v1",
  isLocal = false,
  isVerbose = false,
  maxSteps,
  subagentModels,
  permissionMode = "guarded",
  resumeSessionId,
  isUserScrolledRef,
  setScrollOffset,
  isRightUserScrolledRef,
  setRightScrollTop,
  setPromptHistory,
  openModal,
  closeModal,
}: AgentRunnerOptions) {
  const cwd = process.cwd();
  const subagentModelsRef = useRef(subagentModels);
  subagentModelsRef.current = subagentModels;
  const permissionModeRef = useRef(permissionMode);
  permissionModeRef.current = permissionMode;
  const effortRef = useRef(currentEffort);
  effortRef.current = currentEffort;
  const hostsRef = useRef(new Map<string, SessionHost>());

  const deps = useMemo<SessionHostDeps>(() => {
    const register = (host: SessionHost) => {
      hostsRef.current.set(host.id, host);
      return host;
    };
    const d: SessionHostDeps = {
      runAgent,
      persist: saveSession,
      baseURL,
      isLocal,
      verbose: isVerbose,
      checkAuth: checkProviderAuth,
      subagentModels: () => subagentModelsRef.current ?? {},
      permissionMode: () => permissionModeRef.current,
      reasoningEffort: () => effortRef.current,
      generateTitle: (model, prompt, response) => generateSessionTitle(new Operator({ model, baseURL, isLocal }), prompt, response),
      sessions: {
        create: (from) => register(new SessionHost(d, { cwd, model: from.snapshot().model })),
        open: async (id) => {
          const live = hostsRef.current.get(id);
          if (live) return live;
          const data = await loadSession(id);
          return data ? register(new SessionHost(d, { cwd, model: data.model || currentModel, data })) : null;
        },
      },
    };
    return d;
  }, [baseURL, isLocal, isVerbose]);

  const [host, setHost] = useState(() => {
    const first = new SessionHost(deps, { cwd, model: currentModel });
    hostsRef.current.set(first.id, first);
    return first;
  });
  const [snapshot, setSnapshot] = useState<SessionSnapshot>(() => host.snapshot());
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [pendingPermissions, setPendingPermissions] = useState<Array<{ sessionId: string; requestId: string; tool: string; args: Record<string, unknown>; reason: string }>>([]);
  const [pendingQuestions, setPendingQuestions] = useState<Array<{ sessionId: string; requestId: string; questions: QuestionSpec[] }>>([]);

  useEffect(() => () => {
    for (const session of hostsRef.current.values()) session.dispose();
  }, []);

  useEffect(() => {
    if (!resumeSessionId) return;
    void (async () => {
      const data = typeof resumeSessionId === "string" ? await loadSession(resumeSessionId) : await loadLatestSession(cwd);
      if (!data) return;
      const resumed = new SessionHost(deps, { cwd, model: data.model || currentModel, data });
      hostsRef.current.set(resumed.id, resumed);
      setHost(resumed);
    })();
  }, [resumeSessionId]);

  useEffect(() => {
    host.restoreSecurityMode();
    setSnapshot(host.snapshot());
    if (host.snapshot().model !== currentModel) setCurrentModel(host.snapshot().model);
    const snapEffort = host.snapshot().effort;
    if (snapEffort && snapEffort !== currentEffort) setCurrentEffort?.(snapEffort);
    const { unsubscribe } = host.subscribe((event) => {
      setSnapshot(host.snapshot());
      if (event.type === "permission.requested") {
        setPendingPermissions((pending) => pending.some((item) => item.requestId === event.requestId)
          ? pending
          : [...pending, { sessionId: event.sessionId, requestId: event.requestId, tool: event.tool, args: event.args, reason: event.reason }]);
      } else if (event.type === "questions.requested") {
        setPendingQuestions((pending) => pending.some((item) => item.requestId === event.requestId)
          ? pending : [...pending, { sessionId: event.sessionId, requestId: event.requestId, questions: event.questions }]);
      } else if (event.type === "questions.resolved") {
        setPendingQuestions((pending) => pending.filter((item) => item.requestId !== event.requestId));
      } else if (event.type === "permission.resolved") {
        setPendingPermissions((pending) => pending.filter((item) => item.requestId !== event.requestId));
      } else if (event.type === "turn.started") {
        isUserScrolledRef.current = false;
        setScrollOffset(0);
        isRightUserScrolledRef.current = false;
        setRightScrollTop(0);
      } else if (LIVE_EVENTS.has(event.type) && !isUserScrolledRef.current) {
        setScrollOffset(0);
      } else if (event.type === "session.updated" && event.model) {
        setCurrentModel(event.model);
      } else if (event.type === "session.switched") {
        const next = hostsRef.current.get(event.to);
        if (next) setHost(next);
      }
    });
    return unsubscribe;
  }, [host]);

  useEffect(() => {
    if (host.snapshot().model !== currentModel) host.setModel(currentModel);
  }, [currentModel]);

  useEffect(() => {
    if ((host.snapshot().maxSteps ?? null) !== (maxSteps ?? null)) host.setMaxSteps(maxSteps ?? null);
  }, [host, maxSteps]);

  const current = useMemo(
    () => [...snapshot.threads].reverse().find((t) => t.status === "running") ?? [...snapshot.threads].reverse().find((t) => t.status !== "queued"),
    [snapshot.threads]
  );
  const running = snapshot.status === "running";

  useEffect(() => {
    if (!running || !current) return;
    const tick = () => setElapsedSeconds(Math.floor((Date.now() - current.startTime) / 1000));
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [running, current?.id, current?.startTime]);

  const executeTask = useCallback(
    async (taskText: string, images?: Array<{ mimeType: string; data: string; offset: number }>) => {
      const trimmed = taskText.trim();
      if (!trimmed && !images?.length) return;
      const handled = await host.runCommand(trimmed, { openModal, closeModal, setIsModelSelectorOpen, setPromptHistory });
      if (handled) return;
      if (trimmed) setPromptHistory((prev) => [...prev, trimmed]);
      if (trimmed && !images?.length && host.snapshot().status === "running" && host.steer(trimmed)) {
        return;
      }
      host.startTurn(trimmed, images);
    },
    [host, openModal, closeModal, setIsModelSelectorOpen, setPromptHistory]
  );

  const loadSessionById = useCallback(
    async (id: string) => {
      const next = await deps.sessions?.open(id);
      if (!next) return false;
      setHost(next);
      return true;
    },
    [deps]
  );

  const resetSession = useCallback(() => {
    const next = deps.sessions?.create(host);
    if (next) {
      const preferred = loadPreferredModel();
      if (preferred) next.setModel(preferred);
      deactivateSecuritySession();
      setHost(next);
    }
  }, [deps, host]);

  const setThreads = useCallback((action: Thread[] | ((prev: Thread[]) => Thread[])) => host.writeThreads(action), [host]);
  const pendingPermission = pendingPermissions[0] ?? null;

  return {
    autopilot: Boolean(snapshot.autopilot),
    closedLidReady: Boolean(snapshot.closedLidReady),
    status: snapshot.status,
    stepCount: current?.stepCount ?? 0,
    elapsedSeconds,
    usage: snapshot.usage,
    threads: snapshot.threads,
    setThreads,
    fileEdits: snapshot.fileEdits,
    findings: snapshot.findings,
    securitySnapshot: snapshot.security,
    sessionId: snapshot.id,
    sessionCwd: snapshot.cwd,
    sessionTitle: snapshot.title,
    loadSessionById,
    resetSession,
    executeTask,
    abort: () => host.abort(),
    pendingPermission,
    pendingQuestion: pendingQuestions[0] ?? null,
    resolveQuestions: (answers: Record<string, string> | null) => {
      const request = pendingQuestions[0];
      if (!request) return;
      hostsRef.current.get(request.sessionId)?.resolveQuestions(request.requestId, answers);
    },
    resolvePermission: (decision: "allow" | "deny") => {
      const request = pendingPermissions[0];
      if (!request) return;
      hostsRef.current.get(request.sessionId)?.resolvePermission(request.requestId, decision);
    },
    queuedCount: snapshot.queued,
    clearQueue: () => host.clearQueue(),
  };
}
