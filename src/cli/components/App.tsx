/*
 * App: Central interactive terminal UI for Morpheus.
 * Orchestrates layout, stream rendering, slash commands, modal selectors, and agent turns.
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { Box, Text, useInput } from "ink";
import { Header } from "./Header";
import { UsageFooter } from "./UsageFooter";
import { RIGHT_FOOTER_HEIGHT } from "./DiffColumn";
import { SessionRail } from "./SessionRail";
import { ThreadInspector, type InspectorTab } from "./ThreadInspector";
import { buildActivityLines } from "./activity/buildActivityLines";
import { greetingName } from "../intro/greeting";
import { InputBox } from "./InputBox";
import { ModelSelector, AVAILABLE_MODELS, cacheLiveModels, type ModelOption } from "./ModelSelector";
import { SessionSelector } from "./SessionSelector";
import { SettingsSelector } from "./SettingsSelector";
import { NeoModal } from "./NeoModal";
import { UsageModal } from "./UsageModal";
import { PermissionApproval } from "./PermissionApproval";
import { DiagramModal } from "./DiagramModal";
import { DiffModal } from "./DiffModal";
import { ToolOutputModal } from "./ToolOutputModal";
import { readMarkdownArtifact } from "../markdownArtifacts";
import { ThinkingModal } from "./ThinkingModal";
import { ProgramsModal } from "./ProgramsModal";
import { QuestionFlow } from "./questions/QuestionFlow";
import { gatherContext } from "../../core/context";
import { MORPHEUS_VERSION } from "../../index";
import { modelApiHeaders } from "../../provider/modelApiAuth";
import { cancelThemeTransition, getActiveThemeName, theme, transitionTheme } from "../theme";
import { useThemeTick } from "../hooks/useThemeTick";
import { useSecuritySession } from "../modes/security/useSecuritySession";
import type { Thread, ThreadStep, AppProps, FeedLine, RightLine } from "../types";
import { MATRIX_QUOTES, buildFullScreenIntro, type HeroParallax } from "./MatrixIntro";
import { buildThreadFeedLines } from "./ThreadFeed";
import { useTerminalLayout } from "../hooks/useTerminalLayout";
import { useMouseEvents, type TextSelectionRange } from "../hooks/useMouseEvents";
import { renderLineWithSelection } from "../utils/text";
import { useAgentRunner } from "../hooks/useAgentRunner";
import { useStreamReveal, REDUCED_MOTION } from "../hooks/useStreamReveal";
import { truncateCells } from "../../display/cells";
import type { PermissionMode, SubagentRole } from "../../core/types";
import { loadPermissionMode, loadSubagentModels, savePermissionMode, saveSubagentModels, loadPreferredReasoningEffort, savePreferredReasoningEffort } from "../../core/userSettings";

export type { Thread, ThreadStep, AppProps, FeedLine };

export function App({
  model,
  isLocal = false,
  baseURL,
  isVerbose = false,
  initialTask,
  maxSteps,
  resumeSessionId,
}: AppProps) {
  const [currentModel, setCurrentModel] = useState(model);
  const [availableModelIds, setAvailableModelIds] = useState<string[]>(() => AVAILABLE_MODELS.map((entry) => entry.id));
  const [currentEffort, setCurrentEffort] = useState<string>(() => loadPreferredReasoningEffort() || "medium");
  const [subagentModels, setSubagentModels] = useState(() => loadSubagentModels());
  const security = useSecuritySession();
  const themeVersion = useThemeTick();
  const previousThemeRef = useRef(getActiveThemeName());
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() => loadPermissionMode());
  const [permissionModeSaveError, setPermissionModeSaveError] = useState(false);
  const [workerModelSaveError, setWorkerModelSaveError] = useState(false);
  const [workerModelRole, setWorkerModelRole] = useState<SubagentRole | null>(null);
  const [activeModal, setActiveModal] = useState<"none" | "model" | "session" | "settings" | "diff" | "neo" | "usage" | "programs" | "diagram" | "tool-output" | "thinking" | "questions">("none");
  const [viewMode, setViewMode] = useState<"chat" | "inspector">(resumeSessionId ? "inspector" : "chat");
  const [focusPane, setFocusPane] = useState<"input" | "tree">("input");
  const [inspectorThreadId, setInspectorThreadId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("activity");
  const [inspectorExpandedTurns, setInspectorExpandedTurns] = useState<Set<string>>(() => new Set());
  const [inspectorExpandedSteps, setInspectorExpandedSteps] = useState<Set<string>>(() => new Set());
  const [inspectorExpandedFiles, setInspectorExpandedFiles] = useState<Set<string>>(() => new Set());
  const [inspectorCursorIndex, setInspectorCursorIndex] = useState(0);
  const [selectedToolOutputId, setSelectedToolOutputId] = useState<string | null>(null);
  const [selectedThinkingThreadId, setSelectedThinkingThreadId] = useState<string | null>(null);
  const [selectedFeedToolId, setSelectedFeedToolId] = useState<string | null>(null);
  const [escArmed, setEscArmed] = useState(false);
  const escTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedDiffFile, setSelectedDiffFile] = useState<string | null>(null);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [promptHistory, setPromptHistory] = useState<string[]>([]);
  const [expandedToolIds, setExpandedToolIds] = useState<Set<string>>(new Set());
  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Set<string>>(new Set());
  const [collapsedThreadIds, setCollapsedThreadIds] = useState<Set<string>>(new Set());
  const [expandedFileEdits, setExpandedFileEdits] = useState<Set<string>>(new Set());
  const [rightScrollTop, setRightScrollTop] = useState(0);
  const [isIntroActive, setIsIntroActive] = useState(!initialTask && !resumeSessionId);
  const [introProgress, setIntroProgress] = useState(0);
  const [introTick, setIntroTick] = useState(0);
  const [heroTick, setHeroTick] = useState(0);
  const [heroParallax, setHeroParallax] = useState<HeroParallax>({ nx: 0, ny: 0, active: false });
  const targetMouseRef = useRef<{ nx: number; ny: number; active: boolean }>({ nx: 0, ny: 0, active: false });
  const [inputExtraRows, setInputExtraRows] = useState(0);
  const greetName = useMemo(() => greetingName(), []);
  const [matrixQuote] = useState(() => MATRIX_QUOTES[Math.floor(Math.random() * MATRIX_QUOTES.length)]);
  const persistSubagentModels = (models: typeof subagentModels) => {
    void saveSubagentModels(models).then(
      () => setWorkerModelSaveError(false),
      () => setWorkerModelSaveError(true),
    );
  };
  const updatePermissionMode = (mode: PermissionMode) => {
    setPermissionMode(mode);
    void savePermissionMode(mode).then(
      () => setPermissionModeSaveError(false),
      () => setPermissionModeSaveError(true),
    );
  };

  const isModelSelectorOpen = activeModal === "model";
  const setIsModelSelectorOpen = (open: boolean) => setActiveModal(open ? "model" : "none");
  const openModal = (m: "model" | "session" | "settings" | "diff" | "neo" | "usage" | "programs" | "diagram" | "thinking") => {
    if (m === "thinking") {
      const latestWithThinking = [...threads].reverse().find((t) => t.steps.some((s) => s.type === "thinking" && s.content?.trim()));
      setSelectedThinkingThreadId(latestWithThinking?.id ?? threads[threads.length - 1]?.id ?? null);
      setThinkingScroll(0);
    }
    setActiveModal(m);
  };
  const closeModal = () => {
    setActiveModal("none");
    setSelectedDiffFile(null);
  };
  const openDiffModal = (filePath?: string) => {
    if (filePath) setSelectedDiffFile(filePath);
    setActiveModal("diff");
  };
  const baseContext = useRef(gatherContext(process.cwd()));

  useEffect(() => {
    if (isLocal) return;
    let mounted = true;
    const endpoint = baseURL || "http://127.0.0.1:8787/v1";
    const rootBase = endpoint.endsWith("/v1") ? endpoint.slice(0, -3) : endpoint;
    void fetch(`${rootBase}/v1/models`, { headers: modelApiHeaders(), signal: AbortSignal.timeout(20_000) })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = await response.json() as { data?: ModelOption[] };
        const items = Array.isArray(payload.data) ? payload.data : [];
        const ids = items.map((entry) => entry.id).filter((id): id is string => typeof id === "string");
        if (mounted && items.length > 0) {
          cacheLiveModels(endpoint, items);
          setAvailableModelIds(ids);
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [baseURL, isLocal]);

  useEffect(() => {
    if (security.active) {
      if (getActiveThemeName() !== "attack") {
        previousThemeRef.current = getActiveThemeName();
        transitionTheme("attack", 700);
      }
      return;
    }
    if (getActiveThemeName() === "attack") {
      transitionTheme(previousThemeRef.current, 500);
    }
  }, [security.active, security.target]);

  useEffect(() => () => cancelThemeTransition(), []);
  const initialTaskFired = useRef(false);
  const isUserScrolledRef = useRef(false);
  const maxScrollRef = useRef(0);
  const visibleLinesRef = useRef<FeedLine[]>([]);
  const isRightUserScrolledRef = useRef(false);
  const maxRightScrollRef = useRef(0);
  const visibleRightLinesRef = useRef<RightLine[]>([]);
  const currentRightScrollRef = useRef(0);

  const [stepBudget, setStepBudget] = useState<number | undefined>(maxSteps);

  const {
    status,
    autopilot,
    closedLidReady,
    stepCount,
    elapsedSeconds,
    usage,
    threads,
    setThreads,
    fileEdits,
    findings,
    sessionId,
    sessionCwd,
    sessionTitle,
    loadSessionById,
    resetSession,
    executeTask,
    abort,
    pendingPermission,
    resolvePermission,
    pendingQuestion,
    resolveQuestions,
    queuedCount,
  } = useAgentRunner({
    currentModel,
    setCurrentModel,
    currentEffort,
    setCurrentEffort,
    setIsModelSelectorOpen,
    baseURL,
    isLocal,
    isVerbose,
    maxSteps: stepBudget,
    subagentModels,
    permissionMode,
    initialTask,
    resumeSessionId,
    isUserScrolledRef,
    setScrollOffset,
    isRightUserScrolledRef,
    setRightScrollTop,
    setPromptHistory,
    openModal,
    closeModal,
  });

  useEffect(() => {
    if (REDUCED_MOTION || isIntroActive || threads.length > 0 || activeModal !== "none" || viewMode !== "chat") return;
    const timer = setInterval(() => {
      setHeroTick((t) => (t + 1) % 100_000);
      const target = targetMouseRef.current;
      setHeroParallax((prev) => {
        const dx = target.nx - prev.nx;
        const dy = target.ny - prev.ny;
        if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01 && prev.active === target.active) {
          return prev;
        }
        return {
          nx: prev.nx + dx * 0.22,
          ny: prev.ny + dy * 0.22,
          active: target.active,
        };
      });
    }, 65);
    return () => clearInterval(timer);
  }, [isIntroActive, threads.length, activeModal, viewMode]);

  const [toolOutputScroll, setToolOutputScroll] = useState(0);
  const [markdownPreview, setMarkdownPreview] = useState<ThreadStep | null>(null);
  const markdownPreviewSerial = useRef(0);
  const [thinkingScroll, setThinkingScroll] = useState(0);
  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [textSelection, setTextSelection] = useState<TextSelectionRange | null>(null);
  const copyToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showCopyToast = useCallback((text: string) => {
    if (copyToastTimerRef.current) clearTimeout(copyToastTimerRef.current);
    setCopyToast(`copied ${text.length} chars`);
    copyToastTimerRef.current = setTimeout(() => setCopyToast(null), 2000);
  }, []);
  const [diagramSource, setDiagramSource] = useState("");
  const [diagramScroll, setDiagramScroll] = useState(0);
  const [diagramScrollX, setDiagramScrollX] = useState(0);
  const [diagramZoom, setDiagramZoom] = useState(1);

  const openToolOutput = useCallback((toolId: string) => {
    const cleanId = toolId.replace(/^(?:inspect_|activity_|tool_|card_)/, "");
    const found = threads.flatMap((thread) => thread.steps).find((candidate) => candidate.id === toolId || candidate.id === cleanId);
    if (!found) return;
    setMarkdownPreview(null);
    setSelectedToolOutputId(found.id);
    setToolOutputScroll(0);
    setActiveModal("tool-output");
  }, [threads]);
  const openMarkdownArtifact = (filePath: string) => {
    const id = `markdown_preview_${++markdownPreviewSerial.current}`;
    const step: ThreadStep = { id, type: "tool", name: "markdown_preview", args: { filePath }, output: "Opening document…", isRunning: true };
    setSelectedToolOutputId(null);
    setMarkdownPreview(step);
    setToolOutputScroll(0);
    setActiveModal("tool-output");
    void readMarkdownArtifact(sessionCwd, filePath).then(
      output => setMarkdownPreview(current => current?.id === id ? { ...step, output, isRunning: false } : current),
      () => setMarkdownPreview(current => current?.id === id ? { ...step, output: "Could not open this Markdown file inside the workspace.", isRunning: false, isError: true } : current),
    );
  };
  const selectedToolOutput = markdownPreview ?? (selectedToolOutputId
    ? threads.flatMap((thread) => thread.steps).find((candidate) => candidate.id === selectedToolOutputId) ?? null
    : null);

  const openThinkingModal = useCallback((threadId: string) => {
    setSelectedThinkingThreadId(threadId);
    setThinkingScroll(0);
    setActiveModal("thinking");
  }, []);
  const selectedThinkingThread = selectedThinkingThreadId
    ? threads.find((t) => t.id === selectedThinkingThreadId) ?? null
    : [...threads].reverse().find((t) => t.steps.some((s) => s.type === "thinking" && s.content?.trim())) ?? threads[threads.length - 1] ?? null;

  const {
    frameWidth,
    frameHeight,
    paddingX,
    paddingTop,
    paddingBottom,
    terminalWidth,
    terminalHeight,
    contentWidth,
    contentOffsetX,
    isSplitLayout,
    leftWidth,
    rightWidth,
    inputBoxHeight,
    workspaceHeight,
    usageFooterHeight,
    feedHeight,
    maxLineWidth,
  } = useTerminalLayout();

  const queuedThreads = useMemo(
    () => threads.filter((t) => t.status === "queued"),
    [threads]
  );
  const inputMetaBarHeight = viewMode !== "inspector" || activeModal !== "none" ? 1 : 0;

  const visibleQuestions = pendingQuestion?.questions ?? null;
  // The question card lives above the composer, not in place of the conversation.
  // Keep the card bounded so the activity feed remains visible on short terminals.
  const questionHeight = visibleQuestions
    ? Math.min(Math.max(5, terminalHeight - 12), 9)
    : 0;
  const effectiveWorkspaceHeight = Math.max(
    4,
    workspaceHeight - questionHeight - (viewMode !== "inspector" ? inputExtraRows : 0) - inputMetaBarHeight
  );
  const effectiveFeedHeight = effectiveWorkspaceHeight;

  useEffect(() => {
    if (!isIntroActive) return;
    const startTime = Date.now();
    const duration = 3200;
    const interval = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const rawP = Math.min(1, elapsed / duration);
      setIntroProgress(rawP);
      setIntroTick((prev) => prev + 1);
      if (rawP >= 1) {
        clearInterval(interval);
        setTimeout(() => {
          setIsIntroActive(false);
        }, 100);
      }
    }, 33);
    return () => clearInterval(interval);
  }, [isIntroActive]);

  useMouseEvents({
    onOpenDiagram: source => { setDiagramSource(source); setDiagramScroll(0); setDiagramScrollX(0); setDiagramZoom(1); setActiveModal("diagram"); },
    onInspectThread: (tId) => {
      setInspectorThreadId(tId);
      setInspectorExpandedTurns((prev) => {
        const next = new Set(prev);
        next.add(tId);
        return next;
      });
      setInspectorTab("activity");
      setRightScrollTop(0);
      setViewMode("inspector");
    },
    offsetX: paddingX + contentOffsetX,
    offsetY: paddingTop,
    headerRows: 1,
    activeModal,
    isIntroActive,
    setIsIntroActive,
    isSplitLayout,
    leftWidth,
    visibleLinesRef,
    visibleRightLinesRef,
    maxScrollRef,
    maxRightScrollRef,
    isUserScrolledRef,
    isRightUserScrolledRef,
    currentRightScrollRef,
    setScrollOffset,
    setRightScrollTop,
    setExpandedThinkingIds,
    setCollapsedThreadIds,
    setExpandedFileEdits,
    setExpandedToolIds,
    onOpenFileDiff: openDiffModal,
    onOpenToolOutput: openToolOutput,
    onOpenMarkdownArtifact: openMarkdownArtifact,
    onScrollToolOutput: (delta) => setToolOutputScroll((prev) => Math.max(0, prev + delta)),
    enableHover: !REDUCED_MOTION && !isIntroActive && threads.length === 0 && activeModal === "none" && viewMode === "chat",
    onMouseMove: (col, row) => {
      const nx = Math.max(-1, Math.min(1, (col / Math.max(1, leftWidth)) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((row - 2) / Math.max(1, effectiveFeedHeight)) * 2 - 1));
      targetMouseRef.current = { nx, ny, active: true };
    },
    onOpenThinking: openThinkingModal,
    onScrollThinking: (delta) => setThinkingScroll((prev) => Math.max(0, prev + delta)),
    onCopyText: showCopyToast,
    onSelectionChange: setTextSelection,
    themeVersion,
  });

  const allFeedToolSteps = useMemo(
    () => threads.flatMap((t) => t.steps.filter((s) => s.type === "tool" && s.name !== "task_state")),
    [threads]
  );

  useInput((input, key) => {
    if (input.includes("<") && (input.includes(";") || input.includes("M") || input.includes("m"))) {
      return;
    }
    if (pendingPermission) {
      if (key.ctrl && input.toLowerCase() === "y") {
        resolvePermission("allow");
        return;
      }
      if (key.ctrl && input.toLowerCase() === "n") {
        resolvePermission("deny");
        return;
      }
    }
    if (isIntroActive) {
      setIsIntroActive(false);
      return;
    }
    if (activeModal !== "none" || pendingQuestion) {
      return;
    }
    if (viewMode === "chat" && allFeedToolSteps.length > 0) {
      if (key.ctrl && input.toLowerCase() === "o") {
        const targetId = selectedFeedToolId ?? allFeedToolSteps[allFeedToolSteps.length - 1].id;
        openToolOutput(targetId);
        return;
      }
      if ((key.ctrl && input.toLowerCase() === "p") || (key.meta && key.upArrow)) {
        setSelectedFeedToolId((prev) => {
          const idx = prev ? allFeedToolSteps.findIndex((s) => s.id === prev) : allFeedToolSteps.length;
          const nextIdx = Math.max(0, (idx === -1 ? allFeedToolSteps.length : idx) - 1);
          return allFeedToolSteps[nextIdx].id;
        });
        return;
      }
      if ((key.ctrl && input.toLowerCase() === "n") || (key.meta && key.downArrow)) {
        setSelectedFeedToolId((prev) => {
          if (!prev) return allFeedToolSteps[0].id;
          const idx = allFeedToolSteps.findIndex((s) => s.id === prev);
          const nextIdx = Math.min(allFeedToolSteps.length - 1, idx + 1);
          return allFeedToolSteps[nextIdx].id;
        });
        return;
      }
      if (key.escape && status !== "running" && selectedFeedToolId) {
        setSelectedFeedToolId(null);
        return;
      }
    }
    if (key.escape && status === "running") {
      if (escArmed) {
        if (escTimerRef.current) {
          clearTimeout(escTimerRef.current);
          escTimerRef.current = null;
        }
        setEscArmed(false);
        abort();
      } else {
        setEscArmed(true);
        if (escTimerRef.current) clearTimeout(escTimerRef.current);
        escTimerRef.current = setTimeout(() => {
          escTimerRef.current = null;
          setEscArmed(false);
        }, 1500);
      }
      return;
    }

    if (key.pageUp || (key.ctrl && input === "u")) {
      isUserScrolledRef.current = true;
      setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 5));
      return;
    }

    if (key.pageDown || (key.ctrl && input === "d")) {
      setScrollOffset((prev) => {
        const next = Math.max(0, prev - 5);
        if (next === 0) {
          isUserScrolledRef.current = false;
        }
        return next;
      });
      return;
    }

    if (key.end) {
      isUserScrolledRef.current = false;
      setScrollOffset(0);
      isRightUserScrolledRef.current = false;
      setRightScrollTop(0);
      return;
    }
  });

  const handleTab = () => {
    for (let i = threads.length - 1; i >= 0; i--) {
      const t = threads[i];
      const thinkSteps = t.steps.filter((s) => s.type === "thinking");
      if (thinkSteps.length > 0) {
        setExpandedThinkingIds((prev) => {
          const next = new Set(prev);
          const anyExpanded = thinkSteps.some((s) => next.has(s.id));
          if (anyExpanded) {
            for (const s of thinkSteps) next.delete(s.id);
          } else {
            for (const s of thinkSteps) next.add(s.id);
          }
          return next;
        });
        return;
      }
    }
  };

  useEffect(() => {
    if (status !== "running" && escArmed) {
      setEscArmed(false);
      if (escTimerRef.current) {
        clearTimeout(escTimerRef.current);
        escTimerRef.current = null;
      }
    }
  }, [status, escArmed]);

  useEffect(() => () => {
    if (escTimerRef.current) clearTimeout(escTimerRef.current);
  }, []);

  useEffect(() => {
    if (initialTask && !initialTaskFired.current) {
      initialTaskFired.current = true;
      executeTask(initialTask);
    }
  }, []);

  const revealThread = useMemo(
    () => [...threads].reverse().find((t) => t.status === "running") ?? threads[threads.length - 1],
    [threads]
  );
  const reveal = useStreamReveal(
    revealThread?.response ?? "",
    Boolean(revealThread?.isStreaming),
    !REDUCED_MOTION,
    revealThread?.id
  );

  const allFeedLines = useMemo<FeedLine[]>(() => {
    return buildThreadFeedLines({
      threads,
      leftWidth,
      feedHeight,
      maxLineWidth,
      expandedThinkingIds,
      selectedToolId: selectedFeedToolId,
      matrixQuote,
      heroTick,
      heroParallax,
      elapsedSeconds,
      model: currentModel,
      streamReveal: revealThread
        ? { threadId: revealThread.id, text: reveal.text, glow: reveal.glow }
        : undefined,
    });
  }, [threads, leftWidth, maxLineWidth, feedHeight, expandedThinkingIds, selectedFeedToolId, matrixQuote, heroTick, heroParallax, elapsedSeconds, revealThread, reveal.text, reveal.glow, themeVersion]);

  const maxScroll = Math.max(0, allFeedLines.length - effectiveFeedHeight);
  maxScrollRef.current = maxScroll;

  const visibleLines = useMemo(() => {
    const total = allFeedLines.length;
    if (total <= effectiveFeedHeight) {
      return allFeedLines;
    }
    const clampedOffset = Math.min(scrollOffset, maxScroll);
    const startIndex = Math.max(0, total - effectiveFeedHeight - clampedOffset);
    return allFeedLines.slice(startIndex, startIndex + effectiveFeedHeight);
  }, [allFeedLines, scrollOffset, effectiveFeedHeight, maxScroll]);

  visibleLinesRef.current = visibleLines;

  const rightContentWidth = Math.max(16, rightWidth - 5);

  const rightColumnScrollableHeight = Math.max(1, effectiveWorkspaceHeight - RIGHT_FOOTER_HEIGHT);

  const allRightLines = useMemo<RightLine[]>(() => {
    return buildActivityLines({
      threads,
      edits: fileEdits,
      width: rightContentWidth,
      toggledIds: expandedToolIds,
      openedTurnIds: collapsedThreadIds,
      detailed: true,
    });
  }, [threads, fileEdits, expandedToolIds, collapsedThreadIds, rightContentWidth, elapsedSeconds, themeVersion]);

  const maxRightScroll = Math.max(0, allRightLines.length - rightColumnScrollableHeight);
  maxRightScrollRef.current = maxRightScroll;

  const effectiveRightScroll = isRightUserScrolledRef.current
    ? Math.min(rightScrollTop, maxRightScroll)
    : maxRightScroll;
  currentRightScrollRef.current = effectiveRightScroll;

  const visibleRightLines = useMemo(
    () => allRightLines.slice(effectiveRightScroll, effectiveRightScroll + rightColumnScrollableHeight),
    [allRightLines, effectiveRightScroll, rightColumnScrollableHeight]
  );

  visibleRightLinesRef.current = visibleRightLines;

  const fullIntroLines = useMemo(() => {
    if (!isIntroActive) return [];
    return buildFullScreenIntro(terminalWidth, terminalHeight, introProgress, introTick, matrixQuote, REDUCED_MOTION ? undefined : greetName);
  }, [isIntroActive, terminalWidth, terminalHeight, introProgress, introTick, matrixQuote, greetName]);

  const totalToolCount = useMemo(
    () => threads.reduce((sum, t) => sum + t.steps.filter((s) => s.type === "tool").length, 0),
    [threads]
  );

  if (isIntroActive) {
    return (
      <Box
        backgroundColor={theme.bg}
        flexDirection="column"
        width={frameWidth}
        height={frameHeight}
        paddingX={paddingX}
        paddingTop={paddingTop}
        paddingBottom={paddingBottom}
        overflow="hidden"
      >
        {fullIntroLines.map((line) => (
          <Box key={line.id} height={1} overflow="hidden">
            {line.node}
          </Box>
        ))}
      </Box>
    );
  }

  return (
    <Box
      backgroundColor={theme.bg}
      flexDirection="column"
      alignItems="center"
      width={frameWidth}
      height={frameHeight}
      paddingX={paddingX}
      paddingTop={paddingTop}
      paddingBottom={paddingBottom}
      overflow="hidden"
    >
      <Header
        autopilot={autopilot}
        closedLidReady={closedLidReady}
        version={MORPHEUS_VERSION}
        model={currentModel}
        branch={baseContext.current.branch}
        gitStatus={baseContext.current.gitStatus}
        mode={security.active ? "security" : "coding"}
        target={security.target}
        width={contentWidth}
        viewMode={viewMode}
        toolCount={totalToolCount}
        toast={copyToast}
      />

      <Box flexDirection="row" width={contentWidth} height={effectiveWorkspaceHeight} overflow="hidden">
        {activeModal === "model" ? (
          <ModelSelector
            currentModel={workerModelRole ? subagentModels[workerModelRole] ?? currentModel : currentModel}
            currentEffort={currentEffort}
            selectionContext={workerModelRole ? `${workerModelRole} worker` : undefined}
            onInherit={workerModelRole ? () => {
              const next = { ...subagentModels };
              delete next[workerModelRole];
              setSubagentModels(next);
              persistSubagentModels(next);
              setWorkerModelRole(null);
              setActiveModal("settings");
            } : undefined}
            usage={usage}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            baseURL={baseURL}
            onSelect={(selectedId, selectedEffort) => {
              if (workerModelRole) {
                const next = { ...subagentModels, [workerModelRole]: selectedId };
                setSubagentModels(next);
                persistSubagentModels(next);
                setWorkerModelRole(null);
                setActiveModal("settings");
                return;
              }
              const eff = selectedEffort || currentEffort;
              setCurrentModel(selectedId);
              void import("../../core/userSettings").then(({ savePreferredModel }) =>
                savePreferredModel(selectedId).catch(() => {})
              );
              if (selectedEffort) {
                setCurrentEffort(selectedEffort);
                void savePreferredReasoningEffort(selectedEffort).catch(() => {});
              }
              closeModal();
              const switchThread: Thread = {
                id: `thread_${Date.now()}`,
                index: threads.length + 1,
                prompt: `/model ${selectedId}`,
                response: `switched active model to: \`${selectedId}\` (effort: \`${eff}\`)\nall future turns will route through neo using this model.`,
                isStreaming: false,
                steps: [],
                isExpanded: false,
                status: "completed",
                stepCount: 0,
                startTime: Date.now(),
                durationMs: 0,
              };
              setThreads((prev) => [...prev, switchThread]);
            }}
            onClose={workerModelRole ? () => {
              setWorkerModelRole(null);
              setActiveModal("settings");
            } : closeModal}
          />
        ) : activeModal === "session" ? (
          <SessionSelector
            currentSessionId={sessionId}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            onSelectSession={async (targetId) => {
              closeModal();
              await loadSessionById(targetId);
              setViewMode("inspector");
              setFocusPane("input");
            }}
            onNewSession={() => {
              closeModal();
              resetSession();
            }}
            onClose={closeModal}
          />
        ) : activeModal === "settings" ? (
          <SettingsSelector
            currentModel={currentModel}
            baseURL={baseURL}
            usage={usage}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            maxSteps={stepBudget}
            onUpdateMaxSteps={setStepBudget}
            permissionMode={permissionMode}
            onUpdatePermissionMode={updatePermissionMode}
            permissionModeSaveError={permissionModeSaveError}
            sessionId={sessionId}
            sessionTitle={sessionTitle}
            onOpenModelSelector={() => openModal("model")}
            onOpenWorkerModelSelector={(role) => {
              setWorkerModelRole(role);
              openModal("model");
            }}
            subagentModels={subagentModels}
            workerModelSaveError={workerModelSaveError}
            onOpenSessionSelector={() => openModal("session")}
            onOpenNeoModal={() => openModal("neo")}
            onOpenUsageModal={() => openModal("usage")}
            onResetSession={() => {
              resetSession();
              closeModal();
            }}
            onClose={closeModal}
          />
        ) : activeModal === "neo" ? (
          <NeoModal
            baseURL={baseURL}
            currentModel={currentModel}
            usage={usage}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            onOpenModelSelector={() => openModal("model")}
            onOpenSettings={() => openModal("settings")}
            onClose={closeModal}
          />
        ) : activeModal === "usage" ? (
          <UsageModal
            currentModel={currentModel}
            usage={usage}
            baseURL={baseURL}
            sessionId={sessionId}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            onOpenModelSelector={() => openModal("model")}
            onClose={closeModal}
            threads={threads}
            fileEdits={fileEdits}
          />
        ) : activeModal === "programs" ? (
          <ProgramsModal
            currentModel={currentModel}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            onClose={closeModal}
          />
        ) : activeModal === "diagram" ? (
          <DiagramModal source={diagramSource} externalOffset={diagramScroll} onScrollChange={setDiagramScroll} externalX={diagramScrollX} onScrollXChange={setDiagramScrollX} zoom={diagramZoom} onZoomChange={setDiagramZoom} width={terminalWidth} height={effectiveWorkspaceHeight} onClose={closeModal} />
        ) : activeModal === "diff" ? (
          <DiffModal
            fileEdits={fileEdits}
            selectedFilePath={selectedDiffFile}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            onClose={closeModal}
          />
        ) : activeModal === "thinking" && selectedThinkingThread ? (
          <ThinkingModal
            thread={selectedThinkingThread}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            externalOffset={thinkingScroll}
            onScrollChange={setThinkingScroll}
            onClose={() => {
              setSelectedThinkingThreadId(null);
              closeModal();
            }}
          />
        ) : activeModal === "tool-output" && selectedToolOutput ? (
          <ToolOutputModal
            step={selectedToolOutput}
            width={terminalWidth}
            height={effectiveWorkspaceHeight}
            externalOffset={toolOutputScroll}
            onScrollChange={setToolOutputScroll}
            onClose={() => {
              setSelectedToolOutputId(null);
              setMarkdownPreview(null);
              closeModal();
            }}
          />
        ) : viewMode === "inspector" ? (
          <ThreadInspector
            threads={threads}
            fileEdits={fileEdits}
            width={contentWidth}
            height={effectiveWorkspaceHeight}
            status={status}
            stepCount={stepCount}
            maxSteps={stepBudget}
            elapsedSeconds={elapsedSeconds}
            usage={usage}
            initialThreadId={inspectorThreadId}
            toggledToolIds={expandedToolIds}
            openedTurnIds={collapsedThreadIds}
            scrollTop={rightScrollTop}
            onScrollChange={(next) => {
              isRightUserScrolledRef.current = next < maxRightScrollRef.current;
              setRightScrollTop(next);
            }}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            expandedTurns={inspectorExpandedTurns}
            onExpandedTurnsChange={setInspectorExpandedTurns}
            expandedSteps={inspectorExpandedSteps}
            onExpandedStepsChange={setInspectorExpandedSteps}
            expandedFiles={inspectorExpandedFiles}
            onExpandedFilesChange={setInspectorExpandedFiles}
            cursorIndex={inspectorCursorIndex}
            onCursorIndexChange={setInspectorCursorIndex}
            onOpenToolOutput={openToolOutput}
            onOpenFileDiff={openDiffModal}
            isActive={activeModal === "none" && focusPane === "tree"}
            onClose={() => {
              if (focusPane === "tree") {
                setFocusPane("input");
              } else {
                setViewMode("chat");
              }
            }}
          />
        ) : (
          <>
            <Box
              flexDirection="column"
              width={leftWidth}
              height={effectiveWorkspaceHeight}
            >
              <Box flexDirection="column" height={effectiveFeedHeight} overflow="hidden">
                {visibleLines.map((line, idx) => (
                  <Box key={line.id} height={1} overflow="hidden">
                    {renderLineWithSelection(line.node, idx, "left", textSelection)}
                  </Box>
                ))}
                {Array.from({ length: Math.max(0, effectiveFeedHeight - visibleLines.length) }).map((_, idx) => (
                  <Box key={`feed_pad_${idx}`} height={1} overflow="hidden">
                    <Text>{" ".repeat(leftWidth)}</Text>
                  </Box>
                ))}
              </Box>
            </Box>

            {isSplitLayout && rightWidth > 0 && (
              <SessionRail
                width={rightWidth}
                height={effectiveWorkspaceHeight}
                status={status}
                model={currentModel}
                baseURL={baseURL}
                isLocal={isLocal}
                stepCount={stepCount}
                maxSteps={stepBudget}
                elapsedSeconds={elapsedSeconds}
                usage={usage}
                threads={threads}
                fileEdits={fileEdits}
              />
            )}
          </>
        )}
      </Box>

      {visibleQuestions ? (
        <QuestionFlow
          key={pendingQuestion?.requestId}
          questions={visibleQuestions}
          width={contentWidth}
          height={questionHeight}
          onCancel={() => resolveQuestions(null)}
          onComplete={resolveQuestions}
        />
      ) : null}
      {true ? (
        <>
          <Box
            width={contentWidth}
            height={1}
            paddingX={1}
            flexDirection="row"
            justifyContent="space-between"
            backgroundColor={theme.bg}
            overflow="hidden"
          >
            {queuedThreads.length > 0 ? (
              <Text wrap="truncate-end">
                <Text color={theme.accentBright}>↳ queued ({queuedThreads.length}): </Text>
                <Text color={theme.muted}>
                  {truncateCells(
                    queuedThreads[0].prompt.replace(/\s+/g, " ").trim(),
                    Math.max(12, contentWidth - 40)
                  )}
                </Text>
              </Text>
            ) : escArmed && status === "running" ? (
              <Text color={theme.warning} bold>press esc again to stop working</Text>
            ) : (
              <Box />
            )}
            <Text color={theme.muted}>
              {escArmed && status === "running" && queuedThreads.length > 0 ? (
                <>
                  <Text color={theme.warning} bold>press esc again to stop</Text>
                  <Text color={theme.borderSubtle}>  ·  </Text>
                </>
              ) : queuedThreads.length > 0 ? (
                <>
                  <Text color={theme.border}>esc ×2 stops</Text>
                  <Text color={theme.borderSubtle}>  ·  </Text>
                </>
              ) : null}
              {viewMode === "inspector"
                ? focusPane === "tree"
                  ? "esc type · ← chat"
                  : "tab tree · ← chat"
                : totalToolCount > 0
                ? `→ ${totalToolCount} tools`
                : "→ inspect"}
            </Text>
          </Box>
          <InputBox
            onSubmit={(value, images) => {
              if (!value.trim().startsWith("/")) {
                setViewMode("inspector");
                setFocusPane("input");
              }
              void executeTask(value, images);
            }}
            isDisabled={activeModal !== "none" || Boolean(pendingQuestion) || (viewMode === "inspector" && focusPane === "tree")}
            disabledMessage={
              pendingQuestion ? "answer the questions above · Esc cancels"
                : viewMode === "inspector" && focusPane === "tree"
                ? "browsing activity tree · [↑/↓] move · [enter] expand/open · [esc] back to input"
                : activeModal === "model"
                ? "selecting model... (use [↑/↓] to navigate, [enter] to select, [esc] to cancel)"
                : activeModal === "session"
                ? "browsing sessions... (use [↑/↓] to navigate, [enter] to resume, [esc] to cancel)"
                : activeModal === "settings"
                ? "settings dashboard... (use [↑/↓] to navigate, [enter] to toggle, [esc] to cancel)"
                : pendingPermission
                ? "approval pending · ctrl+y approve once · ctrl+n deny · /new starts another session"
                : activeModal === "diff"
                ? "code & diff inspector... (use [Tab] to toggle pane, [↑/↓] to scroll/select, [←/→] switch files, [esc] to close)"
                : activeModal === "diagram"
                ? "diagram viewer · touchpad scrolls · s shows source · Esc closes"
                : activeModal === "tool-output"
                ? "tool output... (use [↑/↓] to scroll, [c] to copy all, [esc] to close)"
                : undefined
            }
            placeholder={
              status === "running"
                ? queuedCount > 0
                  ? ` [${queuedCount} queued] type prompt to queue or run /command...`
                  : " agent working · type prompt to queue or run /command..."
                : security.active
                ? security.target
                  ? ` attack · describe the next step against ${security.target}...`
                  : " attack · name a target and what you want tested..."
                : undefined
            }
            history={promptHistory}
            width={contentWidth}
            availableModels={availableModelIds}
            cwd={process.cwd()}
            onTab={() => {
              if (viewMode === "inspector") {
                setFocusPane((prev) => (prev === "input" ? "tree" : "input"));
                return;
              }
              handleTab();
            }}
            onExtraRowsChange={setInputExtraRows}
            onInspect={() => {
              setInspectorThreadId(null);
              if (inspectorExpandedTurns.size === 0 && threads.length > 0) {
                setInspectorExpandedTurns(new Set([threads[threads.length - 1].id]));
              }
              setRightScrollTop(0);
              setViewMode("inspector");
              setFocusPane("tree");
            }}
          />
          <UsageFooter
            usage={usage}
            model={currentModel}
            baseURL={baseURL}
            isLocal={isLocal}
            width={contentWidth}
            height={usageFooterHeight}
            minimal={true}
            hintsOnly={isSplitLayout}
            status={status}
            stepCount={stepCount}
            maxSteps={stepBudget}
            elapsedSeconds={elapsedSeconds}
            editCount={fileEdits.length}
          />
        </>
      ) : null}
      {pendingPermission ? (
        <PermissionApproval request={pendingPermission} />
      ) : null}
    </Box>
  );
}
