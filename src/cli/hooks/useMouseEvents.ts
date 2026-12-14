/*
 * useMouseEvents: Hook to handle terminal mouse reporting, click interactions, and scrolling.
 */

import { useEffect, useRef, type MutableRefObject, type Dispatch, type SetStateAction } from "react";
import { spawn } from "node:child_process";
import type { FeedLine, RightLine } from "../types";
import { theme } from "../theme";
import { extractPlainText, type TextSelectionRange } from "../utils/text";

export type { TextSelectionRange };

function copySelectionToClipboard(text: string): void {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  try {
    process.stdout.write(`\x1b]52;c;${encoded}\x07`);
  } catch {}
  try {
    if (process.platform === "win32") {
      const child = spawn("clip", [], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      child.stdin?.end(text, "utf8");
    } else if (process.platform === "darwin") {
      const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
      child.stdin?.end(text, "utf8");
    } else {
      const child = spawn("xclip", ["-selection", "clipboard"], { stdio: ["pipe", "ignore", "ignore"] });
      child.stdin?.end(text, "utf8");
    }
  } catch {}
}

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
  onOpenThinking?: (threadId: string) => void;
  onScrollThinking?: (delta: number) => void;
  onOpenDiagram?: (source: string) => void;
  onOpenMarkdownArtifact?: (filePath: string) => void;
  onInspectThread?: (threadId: string) => void;
  onMouseMove?: (col: number, row: number) => void;
  enableHover?: boolean;
  onCopyText?: (text: string) => void;
  onSelectionChange?: (selection: TextSelectionRange | null) => void;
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
  onOpenThinking,
  onScrollThinking,
  onOpenDiagram,
  onOpenMarkdownArtifact,
  onInspectThread,
  onMouseMove,
  enableHover = false,
  onCopyText,
  onSelectionChange,
  themeVersion,
}: MouseEventsOptions): void {
  const onOpenFileDiffRef = useRef(onOpenFileDiff);
  onOpenFileDiffRef.current = onOpenFileDiff;

  const onOpenToolOutputRef = useRef(onOpenToolOutput);
  onOpenToolOutputRef.current = onOpenToolOutput;
  const onScrollToolOutputRef = useRef(onScrollToolOutput);
  onScrollToolOutputRef.current = onScrollToolOutput;
  const onOpenThinkingRef = useRef(onOpenThinking);
  onOpenThinkingRef.current = onOpenThinking;
  const onScrollThinkingRef = useRef(onScrollThinking);
  onScrollThinkingRef.current = onScrollThinking;

  const onOpenDiagramRef = useRef(onOpenDiagram);
  onOpenDiagramRef.current = onOpenDiagram;
  const onOpenMarkdownArtifactRef = useRef(onOpenMarkdownArtifact);
  onOpenMarkdownArtifactRef.current = onOpenMarkdownArtifact;

  const onInspectThreadRef = useRef(onInspectThread);
  onInspectThreadRef.current = onInspectThread;

  const onMouseMoveRef = useRef(onMouseMove);
  onMouseMoveRef.current = onMouseMove;

  const onCopyTextRef = useRef(onCopyText);
  onCopyTextRef.current = onCopyText;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const dragStartRef = useRef<{ col: number; row: number; pane: "left" | "right" } | null>(null);
  const hasDraggedRef = useRef(false);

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

        if (activeModal === "thinking") {
          if (button === 64) {
            onScrollThinkingRef.current?.(-3);
          } else if (button === 65) {
            onScrollThinkingRef.current?.(3);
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

        if (button === 32 && dragStartRef.current) {
          const start = dragStartRef.current;
          if (col !== start.col || row !== start.row) {
            hasDraggedRef.current = true;
            const lines = start.pane === "right" ? visibleRightLinesRef.current : visibleLinesRef.current;
            if (lines.length > 0) {
              const r1 = Math.max(0, Math.min(lines.length - 1, start.row - (headerRows + 1)));
              const r2 = Math.max(0, Math.min(lines.length - 1, row - (headerRows + 1)));
              const colOffset = start.pane === "right" ? leftWidth + 2 : 1;
              const c1 = Math.max(0, start.col - colOffset);
              const c2 = Math.max(0, col - colOffset);
              const forward = r1 < r2 || (r1 === r2 && c1 <= c2);
              onSelectionChangeRef.current?.({
                pane: start.pane,
                startRow: Math.min(r1, r2),
                endRow: Math.max(r1, r2),
                startCol: forward ? c1 : c2,
                endCol: forward ? c2 : c1,
              });
            }
          }
          continue;
        }

        if (button === 0 && !isRelease) {
          const pane: "left" | "right" = isSplitLayout && col > leftWidth ? "right" : "left";
          dragStartRef.current = { col, row, pane };
          hasDraggedRef.current = false;
          onSelectionChangeRef.current?.(null);
          continue;
        }

        if (button === 0 && isRelease && dragStartRef.current && hasDraggedRef.current) {
          const start = dragStartRef.current;
          dragStartRef.current = null;
          hasDraggedRef.current = false;
          onSelectionChangeRef.current?.(null);
          const lines = start.pane === "right" ? visibleRightLinesRef.current : visibleLinesRef.current;
          if (lines.length > 0) {
            const r1 = Math.max(0, Math.min(lines.length - 1, start.row - (headerRows + 1)));
            const r2 = Math.max(0, Math.min(lines.length - 1, row - (headerRows + 1)));
            const top = Math.min(r1, r2);
            const bottom = Math.max(r1, r2);
            const colOffset = start.pane === "right" ? leftWidth + 2 : 1;
            const c1 = Math.max(0, start.col - colOffset);
            const c2 = Math.max(0, col - colOffset);
            const forward = r1 < r2 || (r1 === r2 && c1 <= c2);
            const startCol = forward ? c1 : c2;
            const endCol = forward ? c2 : c1;
            const picked: string[] = [];
            for (let r = top; r <= bottom; r++) {
              const raw = extractPlainText(lines[r]?.node).trimEnd();
              if (top === bottom) {
                picked.push(raw.slice(startCol, endCol + 1));
              } else if (r === top) {
                picked.push(raw.slice(startCol));
              } else if (r === bottom) {
                picked.push(raw.slice(0, endCol + 1));
              } else {
                picked.push(raw);
              }
            }
            const selected = picked.join("\n").trim();
            if (selected) {
              copySelectionToClipboard(selected);
              onCopyTextRef.current?.(selected);
            }
          }
          continue;
        }

        const isClick = button === 0 && isRelease;
        if (isClick) {
          dragStartRef.current = null;
          hasDraggedRef.current = false;
        }
        if (isSplitLayout && col > leftWidth) {
          if (button === 64) {
            isRightUserScrolledRef.current = true;
            setRightScrollTop(Math.max(0, currentRightScrollRef.current - 2));
          } else if (button === 65) {
            const next = Math.min(maxRightScrollRef.current, currentRightScrollRef.current + 2);
            isRightUserScrolledRef.current = next < maxRightScrollRef.current;
            setRightScrollTop(next);
          } else if (isClick) {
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
          } else if (isClick) {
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
              if (clickedLine?.thinkingThreadId) {
                onOpenThinkingRef.current?.(clickedLine.thinkingThreadId);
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
