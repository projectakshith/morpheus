import React, { useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { FileEditRecord, Thread, ThreadStep } from "../types";
import type { TokenUsage } from "../../core/types";
import { theme } from "../theme";
import { glyphs } from "../glyphs";
import { cellWidth, truncateCells } from "../../display/cells";
import { describeStep } from "../../display/describeStep";
import { groupEditsByFile, parseDiffLines } from "./DiffModal";

export type InspectorTab = "activity" | "diffs" | "tasks";

export interface ThreadInspectorProps {
  threads: Thread[];
  fileEdits: FileEditRecord[];
  width: number;
  height: number;
  status: "idle" | "running" | "aborted" | "error";
  stepCount: number;
  maxSteps?: number;
  elapsedSeconds: number;
  usage?: TokenUsage;
  initialThreadId?: string | null;
  toggledToolIds: Set<string>;
  openedTurnIds: Set<string>;
  scrollTop: number;
  onScrollChange: (next: number) => void;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  expandedTurns: Set<string>;
  onExpandedTurnsChange: React.Dispatch<React.SetStateAction<Set<string>>>;
  expandedSteps: Set<string>;
  onExpandedStepsChange: React.Dispatch<React.SetStateAction<Set<string>>>;
  expandedFiles: Set<string>;
  onExpandedFilesChange: React.Dispatch<React.SetStateAction<Set<string>>>;
  cursorIndex: number;
  onCursorIndexChange: React.Dispatch<React.SetStateAction<number>>;
  onOpenToolOutput?: (toolId: string) => void;
  onOpenFileDiff?: (filePath: string) => void;
  onClose: () => void;
}

interface InspectorRow {
  id: string;
  turnId?: string;
  toggleKey?: string;
  selectTab?: { tab: InspectorTab; threadId: string };
  toolModalId?: string;
  editFilePath?: string;
  isSelectable: boolean;
  render: (selected: boolean, rowWidth: number) => React.ReactNode;
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function buildActivityRows(
  threads: Thread[],
  width: number,
  expandedTurns: Set<string>,
  expandedSteps: Set<string>,
): InspectorRow[] {
  if (threads.length === 0) {
    return [
      {
        id: "act_empty",
        isSelectable: false,
        render: () => <Text color={theme.muted}>  no activity yet — ask something in chat (←) or run /sessions to resume.</Text>,
      },
    ];
  }

  const rows: InspectorRow[] = [];
  const cwd = process.cwd();

  for (let i = threads.length - 1; i >= 0; i--) {
    const t = threads[i];
    const isLatest = i === threads.length - 1;
    const isOpen = expandedTurns.has(t.id) || (expandedTurns.size === 0 && isLatest);
    const toolSteps = t.steps.filter((s) => s.type === "tool");
    const thinkSteps = t.steps.filter((s) => s.type === "thinking");
    const failedCount = toolSteps.filter((s) => s.isError).length;
    const isRunning = t.status === "running";
    const isErr = t.status === "error" || t.status === "aborted";

    const dot = isRunning ? glyphs.running : isErr ? glyphs.error : glyphs.success;
    const dotColor = isRunning ? theme.accentBright : isErr ? theme.error : theme.success;
    const chevron = isOpen ? "▾" : "▸";
    const summaryParts = [`${toolSteps.length} ${toolSteps.length === 1 ? "tool" : "tools"}`];
    if (failedCount > 0) summaryParts.push(`${failedCount} failed`);
    const dur = formatDuration(t.durationMs);
    if (dur) summaryParts.push(dur);
    const rightMeta = summaryParts.join(" · ");

    rows.push({
      id: `turn_${t.id}`,
      turnId: t.id,
      toggleKey: `turn:${t.id}`,
      isSelectable: true,
      render: (selected, rowWidth) => {
        const prefix = selected ? "› " : "  ";
        const leftHead = `${prefix}${chevron} ${dot} `;
        const titleBudget = Math.max(12, rowWidth - cellWidth(leftHead) - cellWidth(rightMeta) - 4);
        const promptPreview = truncateCells(t.prompt.replace(/\s+/g, " ").trim(), titleBudget);
        const used = cellWidth(leftHead) + cellWidth(promptPreview) + cellWidth(rightMeta);
        const pad = Math.max(1, rowWidth - used);
        return (
          <Text wrap="truncate-end" backgroundColor={selected ? theme.bgUser : undefined}>
            <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
            <Text color={theme.muted}>{chevron} </Text>
            <Text color={dotColor}>{dot} </Text>
            <Text color={selected ? theme.accentBright : theme.text} bold>{promptPreview}</Text>
            {" ".repeat(pad)}
            <Text color={failedCount > 0 ? theme.error : theme.muted}>{rightMeta}</Text>
          </Text>
        );
      },
    });

    if (!isOpen) continue;

    // Thinking summary row (expandable)
    if (thinkSteps.length > 0) {
      const thinkKey = `think:${t.id}`;
      const isThinkOpen = expandedSteps.has(thinkKey);
      const totalThinkMs = thinkSteps.reduce((sum, s) => sum + (s.durationMs || 0), 0);
      const thinkMeta = formatDuration(totalThinkMs);

      rows.push({
        id: `think_hdr_${t.id}`,
        turnId: t.id,
        toggleKey: thinkKey,
        isSelectable: true,
        render: (selected, rowWidth) => {
          const prefix = selected ? "› " : "  ";
          const body = `│ ${isThinkOpen ? "▾" : "▸"} ◇ ${thinkSteps.length} ${thinkSteps.length === 1 ? "thought" : "thoughts"}`;
          const pad = Math.max(1, rowWidth - cellWidth(prefix) - cellWidth(body) - cellWidth(thinkMeta));
          return (
            <Text wrap="truncate-end" backgroundColor={selected ? theme.bgUser : undefined}>
              <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
              <Text color={theme.borderSubtle}>│ </Text>
              <Text color={theme.muted}>{isThinkOpen ? "▾" : "▸"} ◇ {thinkSteps.length} {thinkSteps.length === 1 ? "thought" : "thoughts"}</Text>
              {" ".repeat(pad)}
              <Text color={theme.muted}>{thinkMeta}</Text>
            </Text>
          );
        },
      });

      if (isThinkOpen) {
        for (let sIdx = 0; sIdx < thinkSteps.length; sIdx++) {
          const ts = thinkSteps[sIdx];
          const snippet = (ts.content || "").trim().split("\n")[0] || "(empty)";
          rows.push({
            id: `think_line_${ts.id}_${sIdx}`,
            turnId: t.id,
            isSelectable: false,
            render: (_sel, rowWidth) => (
              <Text wrap="truncate-end">
                <Text color={theme.borderSubtle}>  │   </Text>
                <Text color={theme.muted} italic>{truncateCells(snippet, Math.max(10, rowWidth - 6))}</Text>
              </Text>
            ),
          });
        }
      }
    }

    // Tool rows — clean Vercel-style table rows (filtering raw task_state JSON noise)
    for (const step of toolSteps) {
      if (step.name === "task_state") {
        rows.push({
          id: `step_${step.id}`,
          turnId: t.id,
          isSelectable: false,
          render: () => (
            <Text wrap="truncate-end">
              <Text color={theme.borderSubtle}>  │ </Text>
              <Text color={theme.muted}>· state checkpoint</Text>
            </Text>
          ),
        });
        continue;
      }

      const described = describeStep(step, cwd);
      const isQuiet = described.kind === "quiet";
      const running = isQuiet ? described.item.running : described.card.running;
      const failed = isQuiet ? described.item.failed : described.card.failed;
      const rawVerb = isQuiet ? described.item.verb : described.card.verb;
      const rawTarget = isQuiet ? described.item.target : described.card.target;
      const isStepOpen = expandedSteps.has(step.id);
      const stepDot = running ? glyphs.running : failed ? glyphs.error : glyphs.success;
      const stepColor = running ? theme.accentBright : failed ? theme.error : theme.success;
      const verb = rawVerb.padEnd(7);
      const durStr = formatDuration(step.durationMs);
      const statsStr = !isQuiet && described.card.verb === "edit" && !failed && described.card.added !== undefined
        ? `+${described.card.added} −${described.card.removed ?? 0}`
        : isQuiet && described.item.result
        ? described.item.result
        : failed
        ? "failed"
        : durStr;

      rows.push({
        id: `step_${step.id}`,
        turnId: t.id,
        toggleKey: step.id,
        toolModalId: step.id,
        isSelectable: true,
        render: (selected, rowWidth) => {
          const prefix = selected ? "› " : "  ";
          const lead = `${prefix}│ ${isStepOpen ? "▾" : "▸"} ${stepDot} ${verb} `;
          const targetBudget = Math.max(10, rowWidth - cellWidth(lead) - cellWidth(statsStr) - 2);
          const targetText = truncateCells(rawTarget || step.name || "", targetBudget);
          const pad = Math.max(1, rowWidth - cellWidth(lead) - cellWidth(targetText) - cellWidth(statsStr));
          return (
            <Text wrap="truncate-end" backgroundColor={selected ? theme.bgUser : undefined}>
              <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
              <Text color={theme.borderSubtle}>│ </Text>
              <Text color={theme.muted}>{isStepOpen ? "▾" : "▸"} </Text>
              <Text color={stepColor}>{stepDot} </Text>
              <Text color={theme.secondary} bold={selected}>{verb} </Text>
              <Text color={selected ? theme.text : theme.muted}>{targetText}</Text>
              {" ".repeat(pad)}
              <Text color={failed ? theme.error : theme.muted}>{statsStr}</Text>
            </Text>
          );
        },
      });

      if (isStepOpen) {
        const previewLines: string[] = [];
        if (isQuiet) {
          previewLines.push(...described.item.output.slice(0, 8));
        } else {
          const body = described.card.body as {
            kind?: string;
            lines?: Array<string | { text: string }>;
            hunks?: Array<{ rows: Array<{ kind: string; text: string }> }>;
          } | undefined;
          if (body?.kind === "text" && body.lines) {
            previewLines.push(...body.lines.slice(0, 8).map((l) => (typeof l === "string" ? l : l.text)));
          } else if (body?.kind === "code" && body.lines) {
            previewLines.push(...body.lines.slice(0, 8).map((l) => (typeof l === "string" ? l : l.text)));
          } else if (body?.kind === "diff" && body.hunks) {
            for (const h of body.hunks.slice(0, 2)) {
              for (const dl of h.rows.slice(0, 6)) {
                previewLines.push(`${dl.kind === "add" ? "+" : dl.kind === "del" ? "-" : " "} ${dl.text}`);
              }
            }
          }
        }
        if (previewLines.length === 0 && step.outputSummary) {
          previewLines.push(step.outputSummary);
        } else if (previewLines.length === 0 && step.outputPreview?.length) {
          previewLines.push(...step.outputPreview.slice(0, 6));
        }

        if (previewLines.length === 0) {
          previewLines.push("(no output)");
        }

        for (let pIdx = 0; pIdx < previewLines.length; pIdx++) {
          const pLine = previewLines[pIdx];
          rows.push({
            id: `step_body_${step.id}_${pIdx}`,
            turnId: t.id,
            isSelectable: false,
            render: (_sel, rowWidth) => (
              <Text wrap="truncate-end">
                <Text color={theme.borderSubtle}>  │   </Text>
                <Text color={failed ? theme.error : theme.muted}>
                  {truncateCells(pLine, Math.max(10, rowWidth - 6))}
                </Text>
              </Text>
            ),
          });
        }
      }
    }

    rows.push({
      id: `turn_sp_${t.id}`,
      isSelectable: false,
      render: () => <Text>{" "}</Text>,
    });
  }

  return rows;
}

function buildDiffRows(
  fileEdits: FileEditRecord[],
  expandedFiles: Set<string>,
): InspectorRow[] {
  const groups = groupEditsByFile(fileEdits, process.cwd());
  if (groups.length === 0) {
    return [
      {
        id: "diff_empty",
        isSelectable: false,
        render: () => <Text color={theme.muted}>  no file edits recorded in this session yet — press 1 for activity or ← for chat.</Text>,
      },
    ];
  }

  const rows: InspectorRow[] = [];
  for (const group of groups) {
    const isOpen = expandedFiles.has(group.filePath) || expandedFiles.size === 0;
    const stats = `+${group.linesAdded} −${group.linesRemoved}`;
    rows.push({
      id: `diff_hdr_${group.filePath}`,
      toggleKey: group.filePath,
      editFilePath: group.filePath,
      isSelectable: true,
      render: (selected, rowWidth) => {
        const prefix = selected ? "› " : "  ";
        const chevron = isOpen ? "▾" : "▸";
        const left = `${prefix}${chevron} ${group.relPath}`;
        const pad = Math.max(1, rowWidth - cellWidth(left) - cellWidth(stats));
        return (
          <Text wrap="truncate-end" backgroundColor={selected ? theme.bgUser : undefined}>
            <Text color={selected ? theme.accentBright : theme.muted}>{prefix}{chevron} </Text>
            <Text color={selected ? theme.accentBright : theme.text} bold>{truncateCells(group.relPath, Math.max(10, rowWidth - cellWidth(stats) - 6))}</Text>
            {" ".repeat(pad)}
            <Text color={theme.diffAdd} bold>+{group.linesAdded}</Text>
            <Text> </Text>
            <Text color={theme.diffRemove} bold>−{group.linesRemoved}</Text>
          </Text>
        );
      },
    });

    if (isOpen) {
      const diffLines = parseDiffLines(group.diffLines).parsed.slice(0, 24);
      for (let i = 0; i < diffLines.length; i++) {
        const d = diffLines[i];
        const marker = d.type === "add" ? "+" : d.type === "rem" ? "-" : d.type === "hunk" ? "@" : " ";
        const color = d.type === "add"
          ? theme.diffAdd
          : d.type === "rem"
          ? theme.diffRemove
          : d.type === "hunk"
          ? theme.diffHunk
          : theme.muted;
        const bg = d.type === "add" ? theme.bgDiffAdd : d.type === "rem" ? theme.bgDiffRemove : undefined;
        rows.push({
          id: `diff_row_${group.filePath}_${i}`,
          isSelectable: false,
          render: (_sel, rowWidth) => (
            <Text wrap="truncate-end" backgroundColor={bg}>
              <Text color={theme.borderSubtle}>  │ </Text>
              <Text color={color}>{truncateCells(`${marker} ${d.codeText}`, Math.max(6, rowWidth - 4))}</Text>
            </Text>
          ),
        });
      }
      rows.push({
        id: `diff_sp_${group.filePath}`,
        isSelectable: false,
        render: () => <Text>{" "}</Text>,
      });
    }
  }
  return rows;
}

function buildTaskRows(threads: Thread[]): InspectorRow[] {
  if (threads.length === 0) {
    return [
      {
        id: "tasks_empty",
        isSelectable: false,
        render: () => <Text color={theme.muted}>  no tasks in this session yet.</Text>,
      },
    ];
  }

  const rows: InspectorRow[] = [];
  for (let i = threads.length - 1; i >= 0; i--) {
    const t = threads[i];
    const tools = t.steps.filter((s) => s.type === "tool");
    const failed = tools.filter((s) => s.isError).length;
    const isRunning = t.status === "running";
    const isErr = t.status === "error" || t.status === "aborted";
    const dot = isRunning ? glyphs.running : isErr ? glyphs.error : glyphs.success;
    const dotColor = isRunning ? theme.accentBright : isErr ? theme.error : theme.success;
    const dur = formatDuration(t.durationMs);
    const meta = `${tools.length} tools${failed > 0 ? ` · ${failed} err` : ""}${dur ? ` · ${dur}` : ""}`;

    rows.push({
      id: `task_row_${t.id}`,
      selectTab: { tab: "activity", threadId: t.id },
      isSelectable: true,
      render: (selected, rowWidth) => {
        const prefix = selected ? "› " : "  ";
        const tag = `TASK ${t.index}`;
        const lead = `${prefix}${dot} ${tag}  `;
        const promptPreview = truncateCells(t.prompt.replace(/\s+/g, " ").trim(), Math.max(10, rowWidth - cellWidth(lead) - cellWidth(meta) - 2));
        const pad = Math.max(1, rowWidth - cellWidth(lead) - cellWidth(promptPreview) - cellWidth(meta));
        return (
          <Text wrap="truncate-end" backgroundColor={selected ? theme.bgUser : undefined}>
            <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
            <Text color={dotColor}>{dot} </Text>
            <Text color={theme.secondary} bold>{tag}  </Text>
            <Text color={selected ? theme.accentBright : theme.text}>{promptPreview}</Text>
            {" ".repeat(pad)}
            <Text color={theme.muted}>{meta}</Text>
          </Text>
        );
      },
    });
  }
  return rows;
}

export function ThreadInspector({
  threads,
  fileEdits,
  width,
  height,
  status,
  stepCount,
  maxSteps = 25,
  elapsedSeconds,
  scrollTop,
  onScrollChange,
  activeTab,
  onTabChange: setActiveTab,
  expandedTurns,
  onExpandedTurnsChange: setExpandedTurns,
  expandedSteps,
  onExpandedStepsChange: setExpandedSteps,
  expandedFiles,
  onExpandedFilesChange: setExpandedFiles,
  cursorIndex,
  onCursorIndexChange: setCursorIndex,
  onOpenToolOutput,
  onOpenFileDiff,
  onClose,
}: ThreadInspectorProps) {

  const innerWidth = Math.max(20, width);
  const bodyHeight = Math.max(2, height - 5);
  const editFilesCount = useMemo(() => groupEditsByFile(fileEdits, process.cwd()).length, [fileEdits]);

  const rows = useMemo<InspectorRow[]>(() => {
    if (activeTab === "diffs") return buildDiffRows(fileEdits, expandedFiles);
    if (activeTab === "tasks") return buildTaskRows(threads);
    return buildActivityRows(threads, innerWidth, expandedTurns, expandedSteps);
  }, [activeTab, threads, fileEdits, innerWidth, expandedTurns, expandedSteps, expandedFiles]);

  const selectableIndices = useMemo(
    () => rows.map((r, idx) => (r.isSelectable ? idx : -1)).filter((idx) => idx >= 0),
    [rows]
  );

  // Keep cursor on a valid selectable row
  const clampedCursor = useMemo(() => {
    if (selectableIndices.length === 0) return -1;
    if (selectableIndices.includes(cursorIndex)) return cursorIndex;
    return selectableIndices[0];
  }, [selectableIndices, cursorIndex]);

  const maxScroll = Math.max(0, rows.length - bodyHeight);
  const clampedScroll = Math.min(scrollTop, maxScroll);
  const visible = rows.slice(clampedScroll, clampedScroll + bodyHeight);
  const padCount = Math.max(0, bodyHeight - visible.length);

  // Keep cursor scrolled into view
  useEffect(() => {
    if (clampedCursor < 0) return;
    if (clampedCursor < clampedScroll) {
      onScrollChange(clampedCursor);
    } else if (clampedCursor >= clampedScroll + bodyHeight) {
      onScrollChange(Math.min(maxScroll, clampedCursor - bodyHeight + 1));
    }
  }, [clampedCursor, clampedScroll, bodyHeight, maxScroll, onScrollChange]);

  const moveCursor = (delta: number) => {
    if (selectableIndices.length === 0) return;
    const pos = selectableIndices.indexOf(clampedCursor);
    const nextPos = Math.max(0, Math.min(selectableIndices.length - 1, (pos < 0 ? 0 : pos) + delta));
    setCursorIndex(selectableIndices[nextPos]);
  };

  useInput((input, key) => {
    if (key.leftArrow || key.escape) {
      onClose();
      return;
    }
    if (key.tab) {
      const order: InspectorTab[] = ["activity", "diffs", "tasks"];
      setActiveTab(order[(order.indexOf(activeTab) + 1) % order.length]);
      setCursorIndex(0);
      onScrollChange(0);
      return;
    }
    if (input === "1") {
      setActiveTab("activity");
      setCursorIndex(0);
      onScrollChange(0);
      return;
    }
    if (input === "2") {
      setActiveTab("diffs");
      setCursorIndex(0);
      onScrollChange(0);
      return;
    }
    if (input === "3") {
      setActiveTab("tasks");
      setCursorIndex(0);
      onScrollChange(0);
      return;
    }
    if (key.upArrow || input === "k") {
      moveCursor(-1);
      return;
    }
    if (key.downArrow || input === "j") {
      moveCursor(1);
      return;
    }
    if (key.pageUp || (key.ctrl && input === "u")) {
      onScrollChange(Math.max(0, clampedScroll - 8));
      return;
    }
    if (key.pageDown || (key.ctrl && input === "d")) {
      onScrollChange(Math.min(maxScroll, clampedScroll + 8));
      return;
    }
    if (key.return || input === " " || key.rightArrow) {
      const row = clampedCursor >= 0 ? rows[clampedCursor] : undefined;
      if (!row) return;
      if (row.selectTab) {
        setExpandedTurns(new Set([row.selectTab.threadId]));
        setActiveTab(row.selectTab.tab);
        setCursorIndex(0);
        onScrollChange(0);
        return;
      }
      // Enter on a tool call or file diff opens its full-screen page directly
      if (key.return && row.toggleKey && !row.toggleKey.startsWith("turn:") && !row.toggleKey.startsWith("think:")) {
        if (activeTab === "diffs" && row.editFilePath && onOpenFileDiff) {
          onOpenFileDiff(row.editFilePath);
          return;
        }
        if (activeTab === "activity" && row.toolModalId && onOpenToolOutput) {
          onOpenToolOutput(row.toolModalId);
          return;
        }
      }
      // Pressing → on an already-expanded tool or file also opens its full-screen page
      if (key.rightArrow && row.toggleKey && !row.toggleKey.startsWith("turn:")) {
        if (activeTab === "diffs" && expandedFiles.has(row.toggleKey) && row.editFilePath && onOpenFileDiff) {
          onOpenFileDiff(row.editFilePath);
          return;
        }
        if (activeTab === "activity" && expandedSteps.has(row.toggleKey) && row.toolModalId && onOpenToolOutput) {
          onOpenToolOutput(row.toolModalId);
          return;
        }
      }
      if (row.toggleKey) {
        if (row.toggleKey.startsWith("turn:")) {
          const tId = row.toggleKey.slice(5);
          setExpandedTurns((prev) => {
            const next = new Set(prev);
            if (next.has(tId)) next.delete(tId);
            else next.add(tId);
            return next;
          });
        } else if (activeTab === "diffs") {
          setExpandedFiles((prev) => {
            const next = new Set(prev);
            if (next.has(row.toggleKey!)) next.delete(row.toggleKey!);
            else next.add(row.toggleKey!);
            return next;
          });
        } else {
          setExpandedSteps((prev) => {
            const next = new Set(prev);
            if (next.has(row.toggleKey!)) next.delete(row.toggleKey!);
            else next.add(row.toggleKey!);
            return next;
          });
        }
      }
      return;
    }
    if (input === "c") {
      const row = clampedCursor >= 0 ? rows[clampedCursor] : undefined;
      if (row?.turnId) {
        const tId = row.turnId;
        setExpandedTurns((prev) => {
          const next = new Set(prev);
          next.delete(tId);
          return next;
        });
        const hdrIdx = rows.findIndex((r) => r.id === `turn_${tId}`);
        if (hdrIdx >= 0) setCursorIndex(hdrIdx);
      }
      return;
    }
    if (input === "[" || input === "]") {
      const turnIndices = rows
        .map((r, idx) => (r.id.startsWith("turn_") ? idx : -1))
        .filter((idx) => idx >= 0);
      if (turnIndices.length === 0) return;
      if (input === "[") {
        const prev = [...turnIndices].reverse().find((idx) => idx < clampedCursor);
        setCursorIndex(prev ?? turnIndices[0]);
      } else {
        const next = turnIndices.find((idx) => idx > clampedCursor);
        setCursorIndex(next ?? turnIndices[turnIndices.length - 1]);
      }
      return;
    }
    if (input === "o") {
      const row = clampedCursor >= 0 ? rows[clampedCursor] : undefined;
      if (row?.toolModalId && onOpenToolOutput) {
        onOpenToolOutput(row.toolModalId);
      } else if (row?.editFilePath && onOpenFileDiff) {
        onOpenFileDiff(row.editFilePath);
      }
      return;
    }
    if (input === "e") {
      if (expandedTurns.size >= threads.length) {
        setExpandedTurns(new Set());
      } else {
        setExpandedTurns(new Set(threads.map((t) => t.id)));
      }
    }
  });

  const mins = Math.floor(elapsedSeconds / 60);
  const secs = String(elapsedSeconds % 60).padStart(2, "0");
  const statusStr = `${status} · ${stepCount}/${maxSteps} · ${mins}:${secs}`;

  return (
    <Box flexDirection="column" width={width} height={height} overflow="hidden">
      <Box height={1} width={width} overflow="hidden">
        <Text>{" ".repeat(width)}</Text>
      </Box>
      <Box flexDirection="row" width={width} height={1} justifyContent="space-between" overflow="hidden">
        <Box flexDirection="row">
          <Text
            backgroundColor={activeTab === "activity" ? theme.bgUser : undefined}
            color={activeTab === "activity" ? theme.accentBright : theme.muted}
            bold={activeTab === "activity"}
          >
            {"  "}1 activity{"  "}
          </Text>
          <Text color={theme.borderSubtle}> </Text>
          <Text
            backgroundColor={activeTab === "diffs" ? theme.bgUser : undefined}
            color={activeTab === "diffs" ? theme.accentBright : theme.muted}
            bold={activeTab === "diffs"}
          >
            {"  "}2 diffs{editFilesCount > 0 ? ` (${editFilesCount})` : ""}{"  "}
          </Text>
          <Text color={theme.borderSubtle}> </Text>
          <Text
            backgroundColor={activeTab === "tasks" ? theme.bgUser : undefined}
            color={activeTab === "tasks" ? theme.accentBright : theme.muted}
            bold={activeTab === "tasks"}
          >
            {"  "}3 tasks ({threads.length}){"  "}
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text color={theme.muted}>{statusStr}</Text>
        </Box>
      </Box>

      <Box height={1} width={width} overflow="hidden">
        <Text color={theme.borderSubtle}>{"─".repeat(width)}</Text>
      </Box>

      <Box height={1} width={width} overflow="hidden">
        <Text>{" ".repeat(width)}</Text>
      </Box>

      <Box flexDirection="column" width={width} height={bodyHeight} overflow="hidden">
        {visible.map((row, idx) => {
          const globalIdx = clampedScroll + idx;
          const isSelected = globalIdx === clampedCursor;
          return (
            <Box key={row.id} height={1} width={width} overflow="hidden">
              {row.render(isSelected, innerWidth)}
            </Box>
          );
        })}
        {Array.from({ length: padCount }).map((_, idx) => (
          <Box key={`insp_pad_${idx}`} height={1} width={width} overflow="hidden">
            <Text>{" ".repeat(width)}</Text>
          </Box>
        ))}
      </Box>

      <Box height={1} width={width} justifyContent="space-between" overflow="hidden">
        <Text color={theme.muted}>1-3 tabs  ·  ↑/↓ move  ·  space inline  ·  enter full page  ·  c collapse  ·  ← back</Text>
        <Text color={theme.muted}>
          {maxScroll > 0 ? `${clampedScroll + 1}/${maxScroll + 1}` : ""}
        </Text>
      </Box>
    </Box>
  );
}
