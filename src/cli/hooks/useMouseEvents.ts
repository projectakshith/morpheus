/*
 * useMouseEvents: Hook to handle terminal mouse reporting, click interactions, and scrolling.
 */

import { useEffect, useRef, type MutableRefObject, type Dispatch, type SetStateAction } from "react";
import type { FeedLine, RightLine } from "../types";
import { theme } from "../theme";

export interface MouseEventsOptions {
  offsetX?: number;
  offsetY?: number;
  headerRows?: number;
  activeModal?: string;
  isIntroActive: boolean;
  setIsIntroActive: Dispatch<SetStateAction<boolean>>;
  isSplitLayout: boolean;
  leftWidth: number;
  visibleLinesRef: MutableRefObject<FeedLine[]>;
  visibleRightLinesRef: MutableRefObject<RightLine[]>;
  maxScrollRef: MutableRefObject<number>;
  maxRightScrollRef: MutableRefObject<number>;
  isUserScrolledRef: MutableRefObject<boolean>;
  isRightUserScrolledRef: MutableRefObject<boolean>;
  currentRightScrollRef: MutableRefObject<number>;
  setScrollOffset: Dispatch<SetStateAction<number>>;
  setRightScrollTop: Dispatch<SetStateAction<number>>;
  setCollapsedThinkingIds?: Dispatch<SetStateAction<Set<string>>>;
  setExpandedThinkingIds?: Dispatch<SetStateAction<Set<string>>>;
  setCollapsedThreadIds: Dispatch<SetStateAction<Set<string>>>;
  setExpandedFileEdits: Dispatch<SetStateAction<Set<string>>>;
  setExpandedToolIds: Dispatch<SetStateAction<Set<string>>>;
  onOpenFileDiff?: (filePath: string) => void;
  onOpenToolOutput?: (toolId: string) => void;
  onScrollToolOutput?: (delta: number) => void;
  onOpenDiagram?: (source: string) => void;
  onOpenMarkdownArtifact?: (filePath: string) => void;
  onInspectThread?: (threadId: string) => void;
  onMouseMove?: (col: number, row: number) => void;
  enableHover?: boolean;
  themeVersion?: number;
}

export function useMouseEvents({
  offsetX = 0,
  offsetY = 0,
  headerRows = 2,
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
  setCollapsedThinkingIds,
  setExpandedThinkingIds,
  setCollapsedThreadIds,
  setExpandedFileEdits,
  setExpandedToolIds,
  onOpenFileDiff,
  onOpenToolOutput,
  onScrollToolOutput,
  onOpenDiagram,
  onOpenMarkdownArtifact,
  onInspectThread,
  onMouseMove,
  enableHover = false,
  themeVersion,
}: MouseEventsOptions): void {
  const onOpenFileDiffRef = useRef(onOpenFileDiff);
  onOpenFileDiffRef.current = onOpenFileDiff;

  const onOpenToolOutputRef = useRef(onOpenToolOutput);
  onOpenToolOutputRef.current = onOpenToolOutput;
  const onScrollToolOutputRef = useRef(onScrollToolOutput);
  onScrollToolOutputRef.current = onScrollToolOutput;

  const onOpenDiagramRef = useRef(onOpenDiagram);
  onOpenDiagramRef.current = onOpenDiagram;
  const onOpenMarkdownArtifactRef = useRef(onOpenMarkdownArtifact);
  onOpenMarkdownArtifactRef.current = onOpenMarkdownArtifact;

  const onInspectThreadRef = useRef(onInspectThread);
  onInspectThreadRef.current = onInspectThread;

  const onMouseMoveRef = useRef(onMouseMove);
  onMouseMoveRef.current = onMouseMove;

  useEffect(() => {
    try {
      process.stdout.write(`\x1b]11;${theme.bg}\x07`);
      // Only enable any-event hover tracking (1003) when explicitly requested (idle hero screen);
      // use button-event tracking (1002) during active sessions to avoid stdin churn.
      process.stdout.write(enableHover && !isIntroActive ? "\x1b[?1003h\x1b[?1006h" : "\x1b[?1003l\x1b[?1002h\x1b[?1006h");
    } catch {}

    const onData = (chunk: Buffer | string) => {
      const str = typeof chunk === "string" ? chunk : chunk.toString("utf-8");
      const mouseMatches = str.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g);

      for (const match of mouseMatches) {
        const button = parseInt(match[1], 10);
        const col = parseInt(match[2], 10) - offsetX;
        const row = parseInt(match[3], 10) - offsetY;
        const isRelease = match[4] === "m";

        if (col < 1 || row < 1) continue;

        if (isIntroActive) {
          if (button === 0 && !isRelease) {
            setIsIntroActive(false);
          }
          return;
        }

        if (activeModal === "tool-output") {
          if (button === 64) {
            onScrollToolOutputRef.current?.(-3);
          } else if (button === 65) {
            onScrollToolOutputRef.current?.(3);
          }
          return;
        }

        if (activeModal && activeModal !== "none") {
          return;
        }

        if (button === 35) {
          onMouseMoveRef.current?.(col, row);
          continue;
        }

        if (isSplitLayout && col > leftWidth) {
          if (button === 64) {
            isRightUserScrolledRef.current = true;
            setRightScrollTop(Math.max(0, currentRightScrollRef.current - 2));
          } else if (button === 65) {
            const next = Math.min(maxRightScrollRef.current, currentRightScrollRef.current + 2);
            isRightUserScrolledRef.current = next < maxRightScrollRef.current;
            setRightScrollTop(next);
          } else if (button === 0 && !isRelease) {
            const workspaceRow = row - 3;
            if (workspaceRow >= 0 && workspaceRow < visibleRightLinesRef.current.length) {
              const clickedLine = visibleRightLinesRef.current[workspaceRow];
              if (clickedLine?.threadId === "__all_completed_tasks__") {
                setRightScrollTop(currentRightScrollRef.current);
                setCollapsedThreadIds((prev) => {
                  const next = new Set(prev);
                  if (next.has("__all_completed_tasks__")) next.delete("__all_completed_tasks__");
                  else {
                    for (const id of next) if (id.startsWith("close_")) next.delete(id);
                    next.add("__all_completed_tasks__");
                  }
                  return next;
                });
              } else if (clickedLine?.toolModalId && onOpenToolOutputRef.current) {
                onOpenToolOutputRef.current(clickedLine.toolModalId);
              } else if (clickedLine?.threadId) {
                const tId = clickedLine.threadId;
                setRightScrollTop(currentRightScrollRef.current);
                setCollapsedThreadIds((prev) => {
                  const next = new Set(prev);
                  const key = next.has("__all_completed_tasks__") && !tId.startsWith("close_") ? `close_${tId}` : tId;
                  if (next.has(key)) {
                    next.delete(key);
                  } else {
                    next.add(key);
                  }
                  return next;
                });
              } else if (clickedLine?.editFilePath) {
                const fp = clickedLine.editFilePath;
                if (onOpenFileDiff) {
                  onOpenFileDiff(fp);
                } else {
                  setRightScrollTop(currentRightScrollRef.current);
                  setExpandedFileEdits((prev) => {
                    const next = new Set(prev);
                    if (next.has(fp)) {
                      next.delete(fp);
                    } else {
                      next.add(fp);
                    }
                    return next;
                  });
                }
              } else if (clickedLine?.toolId) {
                const clickedId = clickedLine.toolId;
                setRightScrollTop(currentRightScrollRef.current);
                setExpandedToolIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(clickedId)) next.delete(clickedId);
                  else next.add(clickedId);
                  return next;
                });
              }
            }
          }
        } else {
          if (button === 64) {
            isUserScrolledRef.current = true;
            setScrollOffset((prev) => Math.min(maxScrollRef.current, prev + 2));
          } else if (button === 65) {
            setScrollOffset((prev) => {
              const next = Math.max(0, prev - 2);
              if (next === 0) {
                isUserScrolledRef.current = false;
              }
              return next;
            });
          } else if (button === 0 && !isRelease) {
            const workspaceRow = row - (headerRows + 1);
            if (workspaceRow >= 0 && workspaceRow < visibleLinesRef.current.length) {
              const clickedLine = visibleLinesRef.current[workspaceRow];
              if (clickedLine?.markdownArtifactPath) {
                onOpenMarkdownArtifactRef.current?.(clickedLine.markdownArtifactPath);
                return;
              }
              if (clickedLine?.toolModalId) {
                onOpenToolOutputRef.current?.(clickedLine.toolModalId);
                return;
              }
              if (clickedLine?.editFilePath) {
                onOpenFileDiffRef.current?.(clickedLine.editFilePath);
                return;
              }
              if (clickedLine?.diagramSource) {
                onOpenDiagramRef.current?.(clickedLine.diagramSource);
                return;
              }
              if (clickedLine?.inspectThreadId) {
                onInspectThreadRef.current?.(clickedLine.inspectThreadId);
                return;
              }
              if (clickedLine?.stepId) {
                const sId = clickedLine.stepId;
                const toggle = (prev: Set<string>) => {
                  const next = new Set(prev);
                  if (next.has(sId)) {
                    next.delete(sId);
                  } else {
                    next.add(sId);
                  }
                  return next;
                };
                if (setExpandedThinkingIds) {
                  setExpandedThinkingIds(toggle);
                } else if (setCollapsedThinkingIds) {
                  setCollapsedThinkingIds(toggle);
                }
              }
            }
          }
        }
      }
    };

    process.stdin.on("data", onData);

    const cleanup = () => {
      try {
        process.stdout.write("\x1b]111\x07");
        process.stdout.write("\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l");
      } catch {}
      process.stdin.off("data", onData);
      process.off("exit", cleanup);
      process.off("SIGTERM", onSignal);
      process.off("SIGHUP", onSignal);
    };

    const onSignal = () => {
      cleanup();
      process.exit(0);
    };

    process.on("exit", cleanup);
    process.on("SIGTERM", onSignal);
    process.on("SIGHUP", onSignal);
    return cleanup;
  }, [leftWidth, isSplitLayout, isIntroActive, activeModal, enableHover, themeVersion, offsetX, offsetY]);
}
