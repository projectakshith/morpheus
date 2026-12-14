import React, { useEffect, useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import type { FileEditRecord, Thread, ThreadStep } from "../types";
import type { TokenUsage } from "../../core/types";
import { theme } from "../theme";
import { glyphs } from "../glyphs";
import { cellWidth, truncateCells } from "../../display/cells";
import { describeStep } from "../../display/describeStep";
import { groupEditsByFile, parseDiffLines } from "./DiffModal";
import { Split, Lines, Blank, wrapWords } from "./ui/kit";

export type InspectorTab = "activity" | "diffs";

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
  isActive?: boolean;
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
  renderDetail?: (detailWidth: number, detailHeight: number) => React.ReactNode;
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function compactInspectorTarget(raw: string, cwd: string): string {
  let out = raw.trim();
  // Strip redundant leading `cd /mnt/c/... && ` or `echo "..." && ` shell prefixes
  out = out.replace(/^cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*&&\s*/i, "");
  out = out.replace(/^echo\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/i, "");
  // Relativize local workspace paths for readability
  const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const normOut = out.replace(/\\/g, "/");
  if (normCwd && normOut.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
    out = normOut.slice(normCwd.length + 1);
  }
  return out.replace(/\s+/g, " ").trim();
}

function renderStyledLine(line: string, keyPrefix: string, baseColor: string): React.ReactNode {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <Text key={keyPrefix} color={baseColor}>
      {parts.map((part, idx) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <Text key={`${keyPrefix}_b_${idx}`} color={theme.text} bold>
              {part.slice(2, -2)}
            </Text>
          );
        }
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <Text key={`${keyPrefix}_c_${idx}`} color={theme.accentBright}>
              {part.slice(1, -1)}
            </Text>
          );
        }
        return <Text key={`${keyPrefix}_t_${idx}`}>{part}</Text>;
      })}
    </Text>
  );
}

function cleanBashSummary(cmd: string): string {
  // Strip shell redirections and trailing head/tail/wc pipes for a clean summary
  const stripped = cmd
    .replace(/\s+\d*>&\d+/g, "")
    .replace(/\s+\d*>\s*\/dev\/null/g, "")
    .replace(/\s*\|\s*(?:head|tail|wc|sort|uniq)\b[^|]*$/gi, "")
    .trim();
  return stripped || cmd.trim();
}

function summarizeStepTools(tools: ThreadStep[], cwd: string): {
  summary: string;
  failedCount: number;
  runningTool?: string;
} {
  let failedCount = 0;
  let runningTool: string | undefined;
  const parts: string[] = [];
  for (const s of tools) {
    const described = describeStep(s, cwd);
    const isQuiet = described.kind === "quiet";
    const failed = isQuiet ? described.item.failed : described.card.failed;
    const running = isQuiet ? described.item.running : described.card.running;
    const verb = isQuiet ? described.item.verb : described.card.verb;
    const rawTarget = isQuiet ? described.item.target : described.card.target;
    const compacted = compactInspectorTarget(rawTarget || s.name || "", cwd);
    const shortTarget = verb === "run"
      ? cleanBashSummary(compacted).slice(0, 28)
      : compacted.replace(/\\/g, "/").split("/").pop() || verb;
    if (failed) failedCount++;
    if (running && !runningTool) runningTool = `${verb} ${shortTarget}`;
    if (parts.length < 2) parts.push(`${verb} ${shortTarget}`);
  }
  const suffix = tools.length > 2 ? ` +${tools.length - 2}` : "";
  return {
    summary: runningTool ? `${runningTool}…` : `${parts.join(", ")}${suffix}`,
    failedCount,
    runningTool,
  };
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

  const blankRow = (id: string, turnId?: string): InspectorRow => ({
    id,
    turnId,
    isSelectable: false,
    render: () => <Text>{" "}</Text>,
  });

  const renderToolRow = (
    step: ThreadStep,
    t: Thread,
    rowIdPrefix: string,
    indent: string,
  ) => {
    const described = describeStep(step, cwd);
    const isQuiet = described.kind === "quiet";
    const running = isQuiet ? described.item.running : described.card.running;
    const failed = isQuiet ? described.item.failed : described.card.failed;
    const rawVerb = (isQuiet ? described.item.verb : described.card.verb).slice(0, 6);
    const rawTarget = isQuiet ? described.item.target : described.card.target;
    const stepDot = running ? "●" : failed ? "×" : "✓";
    const stepColor = running ? theme.accentBright : failed ? theme.error : theme.success;
    const verb = rawVerb.padEnd(6);
    const durStr = formatDuration(step.durationMs);
    const statsStr = !isQuiet && described.card.verb === "edit" && !failed && described.card.added !== undefined
      ? `+${described.card.added} -${described.card.removed ?? 0}`
      : isQuiet && described.item.result
      ? described.item.result
      : failed
      ? "failed"
      : durStr;
    const rightCol = statsStr.padStart(8);
    const cleanedTarget = compactInspectorTarget(rawTarget || step.name || "", cwd);

    const previewLines: Array<{ text: string; kind: "add" | "del" | "norm" }> = [];
    if (isQuiet) {
      for (const l of described.item.output.slice(0, 24)) {
        previewLines.push({ text: l, kind: "norm" });
      }
    } else {
      const body = described.card.body as {
        kind?: string;
        lines?: Array<string | { text: string }>;
        hunks?: Array<{ rows: Array<{ kind: string; text: string }> }>;
      } | undefined;
      if ((body?.kind === "text" || body?.kind === "code") && body.lines) {
        for (const l of body.lines.slice(0, 24)) {
          previewLines.push({ text: typeof l === "string" ? l : l.text, kind: "norm" });
        }
      } else if (body?.kind === "diff" && body.hunks) {
        for (const h of body.hunks.slice(0, 4)) {
          for (const dl of h.rows.slice(0, 12)) {
            const p = dl.kind === "add" ? "+ " : dl.kind === "del" ? "- " : "  ";
            previewLines.push({
              text: `${p}${dl.text}`,
              kind: dl.kind === "add" ? "add" : dl.kind === "del" ? "del" : "norm",
            });
          }
        }
      }
    }
    if (previewLines.length === 0 && step.output) {
      for (const l of step.output.split(/\r?\n/).slice(0, 30)) {
        previewLines.push({ text: l, kind: "norm" });
      }
    } else if (previewLines.length === 0 && step.outputSummary) {
      previewLines.push({ text: step.outputSummary, kind: "norm" });
    } else if (previewLines.length === 0 && step.outputPreview?.length) {
      for (const l of step.outputPreview.slice(0, 20)) {
        previewLines.push({ text: l, kind: "norm" });
      }
    }

    rows.push({
      id: `${rowIdPrefix}_${step.id}`,
      turnId: t.id,
      toolModalId: step.id,
      isSelectable: true,
      render: (selected, rowWidth) => {
        const prefix = selected ? "› " : "  ";
        const lead = `${prefix}${indent}${stepDot} ${verb}  `;
        const targetBudget = Math.max(8, rowWidth - cellWidth(lead) - cellWidth(rightCol) - 2);
        const targetText = truncateCells(cleanedTarget, targetBudget);
        const pad = Math.max(2, rowWidth - cellWidth(lead) - cellWidth(targetText) - cellWidth(rightCol));
        return (
          <Text wrap="truncate-end">
            <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
            <Text color={theme.borderSubtle}>{indent}</Text>
            <Text color={stepColor} bold={failed}>{stepDot} </Text>
            <Text color={failed ? theme.error : theme.secondary} bold={selected}>{verb}  </Text>
            <Text color={selected || failed ? theme.text : theme.muted}>{targetText}</Text>
            {" ".repeat(pad)}
            <Text color={failed ? theme.error : theme.muted}>{rightCol}</Text>
          </Text>
        );
      },
      renderDetail: (dw, dh) => {
        const contentW = Math.max(16, dw - 2);
        return (
          <Lines height={dh}>
            <Text wrap="truncate-end">
              <Text color={stepColor} bold>{stepDot} {rawVerb}</Text>
              {durStr ? <Text color={theme.muted}>{`  ·  ${durStr}`}</Text> : null}
              {failed ? <Text color={theme.error} bold>{"  ·  failed"}</Text> : null}
            </Text>
            <Text color={theme.borderSubtle}>{"─".repeat(contentW)}</Text>
            {wrapWords(cleanedTarget || step.name || "", contentW).map((line, idx) => (
              <Text key={`tgt_${idx}`} color={theme.text} bold>{line}</Text>
            ))}
            <Blank />
            {previewLines.length === 0 ? (
              <Text color={theme.muted}>(no output recorded)</Text>
            ) : (
              previewLines.flatMap((pl, idx) =>
                wrapWords(pl.text, contentW).map((wl, wIdx) => (
                  <Text
                    key={`out_${idx}_${wIdx}`}
                    color={failed ? theme.error : pl.kind === "add" ? theme.diffAdd : pl.kind === "del" ? theme.diffRemove : theme.muted}
                  >
                    {wl}
                  </Text>
                ))
              )
            )}
          </Lines>
        );
      },
    });
  };

  for (let i = threads.length - 1; i >= 0; i--) {
    const t = threads[i];
    const isLatest = i === threads.length - 1;
    const isOpen = expandedTurns.has(t.id) || (expandedTurns.size === 0 && isLatest);
    const orderedSteps = t.steps.filter((s) => s.name !== "task_state");
    const toolSteps = orderedSteps.filter((s) => s.type === "tool");
    const failedCount = toolSteps.filter((s) => s.isError).length;
    const isRunning = t.status === "running";
    const isErr = t.status === "error" || t.status === "aborted";

    const dot = isRunning ? "●" : isErr ? "×" : "✓";
    const dotColor = isRunning ? theme.accentBright : isErr ? theme.error : theme.success;
    const statusText = isRunning ? "running" : t.status === "aborted" ? "aborted" : isErr ? "error" : "done";
    const chevron = isOpen ? "▾" : "▸";
    const dur = formatDuration(t.durationMs);
    const metaParts: string[] = [];
    if (toolSteps.length > 0) metaParts.push(`${toolSteps.length}t`);
    if (failedCount > 0) metaParts.push(`${failedCount}f`);
    if (dur) metaParts.push(dur);
    const rightMeta = metaParts.join(" · ");

    rows.push({
      id: `turn_${t.id}`,
      turnId: t.id,
      toggleKey: `turn:${t.id}`,
      isSelectable: true,
      render: (selected, rowWidth) => {
        const prefix = selected ? "› " : "  ";
        const leftHead = `${prefix}${chevron} ${dot} `;
        const titleBudget = Math.max(10, rowWidth - cellWidth(leftHead) - cellWidth(rightMeta) - 2);
        const promptPreview = truncateCells(t.prompt.replace(/\s+/g, " ").trim(), titleBudget);
        const used = cellWidth(leftHead) + cellWidth(promptPreview) + cellWidth(rightMeta);
        const pad = Math.max(1, rowWidth - used);
        return (
          <Text wrap="truncate-end">
            <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
            <Text color={theme.muted}>{chevron} </Text>
            <Text color={dotColor} bold>{dot} </Text>
            <Text color={selected ? theme.accentBright : theme.text} bold>{promptPreview}</Text>
            {" ".repeat(pad)}
            <Text color={failedCount > 0 || isErr ? theme.error : theme.muted}>{rightMeta}</Text>
          </Text>
        );
      },
      renderDetail: (dw, dh) => {
        const contentW = Math.max(16, dw - 2);
        const wrapMultiline = (text: string) =>
          text.split(/\r?\n/).flatMap((p) => (!p.trim() ? [""] : wrapWords(p, contentW)));
        return (
          <Lines height={dh}>
            <Text wrap="truncate-end">
              <Text color={dotColor} bold>{dot} {statusText}</Text>
              {toolSteps.length > 0 ? <Text color={theme.muted}>{`  ·  ${toolSteps.length} ${toolSteps.length === 1 ? "tool" : "tools"}`}</Text> : null}
              {failedCount > 0 ? <Text color={theme.error}>{`  ·  ${failedCount} failed`}</Text> : null}
              {dur ? <Text color={theme.muted}>{`  ·  ${dur}`}</Text> : null}
            </Text>
            <Text color={theme.borderSubtle}>{"─".repeat(contentW)}</Text>
            <Text color={theme.muted} bold>you</Text>
            {wrapMultiline(t.prompt.trim()).map((line, idx) =>
              line === "" ? (
                <Blank key={`p_sp_${idx}`} />
              ) : (
                <Text key={`p_${idx}`}>
                  <Text color={theme.accent}>┃ </Text>
                  <Text color={theme.secondary}>{line}</Text>
                </Text>
              )
            )}
            {t.response?.trim() ? (
              <>
                <Blank />
                <Text color={theme.accentBright} bold>▰ morpheus</Text>
                {wrapMultiline(t.response.trim()).map((line, idx) =>
                  line === "" ? <Blank key={`r_sp_${idx}`} /> : renderStyledLine(line, `r_${idx}`, theme.text)
                )}
              </>
            ) : isRunning ? (
              <>
                <Blank />
                <Text color={theme.accentBright} bold>live</Text>
                <Text color={theme.muted}>
                  {(() => {
                    const lastStep = orderedSteps[orderedSteps.length - 1];
                    if (lastStep?.type === "tool") {
                      return `${lastStep.isRunning ? "running" : "ran"} ${lastStep.name || "tool"}`;
                    }
                    if (lastStep?.type === "thinking") {
                      const preview = (lastStep.content || "").trim().split(/\r?\n/)[0]?.trim();
                      return preview ? truncateCells(preview, contentW) : "thinking…";
                    }
                    return "working…";
                  })()}
                </Text>
              </>
            ) : null}
          </Lines>
        );
      },
    });

    if (!isOpen) continue;

    // Build segmented blocks chronologically (step 1..N), then place current/latest step on top.
    // Only the latest step in the turn is expanded by default; older steps collapse into 1-line summaries.
    interface StepBlock {
      thinkStepId?: string;
      thinkRow?: (toolsInStep: ThreadStep[], isOpen: boolean, branchPrefix: string) => InspectorRow;
      toolSteps: ThreadStep[];
      noteRows: InspectorRow[];
    }
    const blocks: StepBlock[] = [];
    let currentBlock: StepBlock | null = null;
    const ensureBlock = (): StepBlock => {
      if (!currentBlock) {
        currentBlock = { toolSteps: [], noteRows: [] };
        blocks.push(currentBlock);
      }
      return currentBlock;
    };

    let stepBlockIndex = 0;
    for (let sIdx = 0; sIdx < orderedSteps.length; sIdx++) {
      const step = orderedSteps[sIdx];

      if (step.type === "thinking") {
        currentBlock = { thinkStepId: step.id, toolSteps: [], noteRows: [] };
        blocks.push(currentBlock);
        stepBlockIndex += 1;
        const rawLines = (step.content || "").trim().split(/\r?\n/).map((l) => l.trimEnd());
        const firstLine = rawLines.find((l) => l.trim().length > 0)?.trim() || (step.isRunning ? "thinking…" : "(no thought text)");
        const thinkDur = formatDuration(step.durationMs);
        const stepLabel = `step ${stepBlockIndex}`;

        // Collect immediate assistant note(s) following this thought so the right pane shows them together
        const stepNotes: string[] = [];
        for (let nIdx = sIdx + 1; nIdx < orderedSteps.length && orderedSteps[nIdx].type === "note"; nIdx++) {
          const nt = (orderedSteps[nIdx].content || "").trim();
          if (nt) stepNotes.push(nt);
        }

        const stepToggleKey = `think:${step.id}`;
        currentBlock.thinkRow = (toolsInStep: ThreadStep[], stepOpen: boolean, branchPrefix: string): InspectorRow => {
          const toolCount = toolsInStep.length;
          const { summary: actionSummary, failedCount: stepFailed, runningTool } = summarizeStepTools(toolsInStep, cwd);
          const headline = toolCount > 0 ? actionSummary : firstLine;
          const stepIcon = runningTool ? "● " : stepFailed > 0 ? "✕ " : "◇ ";
          const stepIconColor = runningTool ? theme.accentBright : stepFailed > 0 ? theme.error : theme.secondary;
          return {
          id: `think_${step.id}`,
          turnId: t.id,
          toggleKey: toolCount > 0 ? stepToggleKey : undefined,
          isSelectable: true,
          render: (selected, rowWidth) => {
            const prefix = selected ? "› " : "  ";
            const stepChev = toolCount > 0 ? (stepOpen ? "▾ " : "▸ ") : "";
            const lead = `${prefix}${branchPrefix}${stepChev}${stepIcon}${stepLabel}  `;
            const meta = [
              toolCount > 0 ? `${toolCount}t` : "",
              stepFailed > 0 ? `${stepFailed}f` : "",
              thinkDur,
            ].filter(Boolean).join(" · ");
            const rightCol = meta.padStart(Math.max(6, cellWidth(meta)));
            const titleBudget = Math.max(8, rowWidth - cellWidth(lead) - cellWidth(rightCol) - 2);
            const preview = truncateCells(headline, titleBudget);
            const pad = Math.max(1, rowWidth - cellWidth(lead) - cellWidth(preview) - cellWidth(rightCol));
            return (
              <Text wrap="truncate-end">
                <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
                <Text color={theme.borderSubtle}>{branchPrefix}</Text>
                <Text color={theme.muted}>{stepChev}</Text>
                <Text color={stepIconColor}>{stepIcon}</Text>
                <Text color={selected ? theme.accentBright : theme.text} bold>{stepLabel}  </Text>
                <Text color={runningTool ? theme.accentBright : selected ? theme.text : theme.muted}>{preview}</Text>
                {" ".repeat(pad)}
                <Text color={stepFailed > 0 ? theme.error : theme.muted}>{rightCol}</Text>
              </Text>
            );
          },
          renderDetail: (dw, dh) => {
            const contentW = Math.max(16, dw - 2);
            return (
              <Lines height={dh}>
                <Text wrap="truncate-end">
                  <Text color={stepIconColor} bold>{stepIcon}{stepLabel}</Text>
                  {thinkDur ? <Text color={theme.muted}>{`  ·  ${thinkDur}`}</Text> : null}
                  {toolCount > 0 ? <Text color={theme.muted}>{`  ·  ${toolCount} ${toolCount === 1 ? "tool" : "tools"}`}</Text> : null}
                  {stepFailed > 0 ? <Text color={theme.error} bold>{`  ·  ${stepFailed} failed`}</Text> : null}
                </Text>
                <Text color={theme.borderSubtle}>{"─".repeat(contentW)}</Text>
                {toolCount > 0 ? (
                  <>
                    <Text color={theme.secondary} bold>actions</Text>
                    {toolsInStep.map((ts) => {
                      const d = describeStep(ts, cwd);
                      const q = d.kind === "quiet";
                      const f = q ? d.item.failed : d.card.failed;
                      const r = q ? d.item.running : d.card.running;
                      const v = (q ? d.item.verb : d.card.verb).slice(0, 6).padEnd(6);
                      const tg = compactInspectorTarget((q ? d.item.target : d.card.target) || ts.name || "", cwd);
                      const mark = r ? "●" : f ? "×" : "✓";
                      const col = r ? theme.accentBright : f ? theme.error : theme.success;
                      return (
                        <Text key={`act_${ts.id}`} wrap="truncate-end">
                          <Text color={col}>{mark} </Text>
                          <Text color={f ? theme.error : theme.secondary}>{v} </Text>
                          <Text color={f ? theme.error : theme.text}>{truncateCells(tg, Math.max(10, contentW - 10))}</Text>
                        </Text>
                      );
                    })}
                    <Blank />
                    <Text color={theme.secondary} bold>reasoning</Text>
                  </>
                ) : null}
                {rawLines.length === 0 || (rawLines.length === 1 && !rawLines[0]) ? (
                  <Text color={theme.muted}>{step.isRunning ? "thinking…" : "(no thought text)"}</Text>
                ) : (
                  rawLines.flatMap((line, idx) =>
                    !line.trim()
                      ? [<Blank key={`tb_sp_${idx}`} />]
                      : wrapWords(line, contentW).map((wl, wIdx) => (
                          <Text key={`tb_${idx}_${wIdx}`} color={theme.muted}>{wl}</Text>
                        ))
                  )
                )}
                {stepNotes.length > 0 ? (
                  <>
                    <Blank />
                    <Text color={theme.secondary} bold>note</Text>
                    {stepNotes.flatMap((nt, nIdx) =>
                      wrapWords(nt, contentW).map((wl, wIdx) => (
                        <Text key={`sn_${nIdx}_${wIdx}`} color={theme.text}>{wl}</Text>
                      ))
                    )}
                  </>
                ) : null}
              </Lines>
            );
          },
          };
        };
        continue;
      }

      if (step.type === "note") {
        const prev = sIdx > 0 ? orderedSteps[sIdx - 1] : undefined;
        if (prev?.type === "thinking" || prev?.type === "note") continue;
        const noteText = (step.content || "").replace(/\s+/g, " ").trim();
        if (!noteText) continue;
        ensureBlock().noteRows.push({
          id: `note_${step.id}`,
          turnId: t.id,
          isSelectable: true,
          render: (selected, rowWidth) => (
            <Text wrap="truncate-end">
              <Text color={selected ? theme.accentBright : theme.muted}>{selected ? "› " : "  "}</Text>
              <Text color={theme.muted}>  · {truncateCells(noteText, Math.max(10, rowWidth - 6))}</Text>
            </Text>
          ),
          renderDetail: (dw, dh) => {
            const contentW = Math.max(16, dw - 2);
            return (
              <Lines height={dh}>
                <Text color={theme.secondary} bold>note</Text>
                <Text color={theme.borderSubtle}>{"─".repeat(contentW)}</Text>
                {wrapWords(step.content || "", contentW).map((wl, wIdx) => (
                  <Text key={`nt_${wIdx}`} color={theme.text}>{wl}</Text>
                ))}
              </Lines>
            );
          },
        });
        continue;
      }

      if (step.type === "tool") {
        ensureBlock().toolSteps.push(step);
      }
    }

    const RECENT_STEP_LIMIT = 5;
    const earlierToggleKey = `earlier:${t.id}`;
    const showAllSteps = blocks.length <= RECENT_STEP_LIMIT || expandedSteps.has(earlierToggleKey);
    const visibleStartIdx = showAllSteps ? 0 : blocks.length - RECENT_STEP_LIMIT;

    for (let bIdx = blocks.length - 1; bIdx >= visibleStartIdx; bIdx--) {
      const block = blocks[bIdx];
      const isLatestBlock = bIdx === blocks.length - 1;
      const isLastRenderedBlock = bIdx === 0 && showAllSteps;
      const stepToggleKey = block.thinkStepId ? `think:${block.thinkStepId}` : undefined;
      const stepOpen = stepToggleKey
        ? expandedSteps.has(stepToggleKey) || (isLatestBlock && !expandedSteps.has(`collapsed:${stepToggleKey}`))
        : true;
      const stepBranch = isLastRenderedBlock ? "└─ " : "├─ ";
      const childStem = block.thinkRow ? (isLastRenderedBlock ? "   " : "│  ") : "";
      if (block.thinkRow) {
        rows.push(block.thinkRow(block.toolSteps, stepOpen, stepBranch));
      }
      if (stepOpen) {
        rows.push(...block.noteRows);
        block.toolSteps.forEach((toolStep, toolIdx) => {
          const isLastTool = toolIdx === block.toolSteps.length - 1;
          const toolBranch = isLastTool ? "└─ " : "├─ ";
          renderToolRow(toolStep, t, "step", `${childStem}${toolBranch}`);
        });
      }
    }

    if (!showAllSteps) {
      const earlierBlocks = blocks.slice(0, visibleStartIdx);
      const earlierTools = earlierBlocks.reduce((n, b) => n + b.toolSteps.length, 0);
      const earlierFailed = earlierBlocks.reduce(
        (n, b) => n + b.toolSteps.filter((s) => s.isError).length,
        0
      );
      const earlierMeta = [
        `${earlierTools}t`,
        earlierFailed > 0 ? `${earlierFailed}f` : "",
      ].filter(Boolean).join(" · ");
      rows.push({
        id: `earlier_${t.id}`,
        turnId: t.id,
        toggleKey: earlierToggleKey,
        isSelectable: true,
        render: (selected, rowWidth) => {
          const prefix = selected ? "› " : "  ";
          const label = `▸ ${earlierBlocks.length} earlier steps`;
          const rightCol = earlierMeta.padStart(Math.max(6, cellWidth(earlierMeta)));
          const pad = Math.max(1, rowWidth - cellWidth(prefix) - 3 - cellWidth(label) - cellWidth(rightCol));
          return (
            <Text wrap="truncate-end">
              <Text color={selected ? theme.accentBright : theme.muted}>{prefix}</Text>
              <Text color={theme.borderSubtle}>└─ </Text>
              <Text color={selected ? theme.accentBright : theme.muted}>{label}</Text>
              {" ".repeat(pad)}
              <Text color={earlierFailed > 0 ? theme.error : theme.muted}>{rightCol}</Text>
            </Text>
          );
        },
        renderDetail: (dw, dh) => (
          <Lines height={dh}>
            <Text color={theme.secondary} bold>{earlierBlocks.length} earlier steps</Text>
            <Text color={theme.borderSubtle}>{"─".repeat(Math.max(16, dw - 2))}</Text>
            <Text color={theme.muted}>Press Enter or Space to expand all {blocks.length} steps in this turn.</Text>
          </Lines>
        ),
      });
    }

    rows.push(blankRow(`turn_sp_${t.id}`));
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
  isActive = true,
  onClose,
}: ThreadInspectorProps) {

  const innerWidth = Math.max(20, width);
  const bodyHeight = Math.max(2, height - 5);
  const editFilesCount = useMemo(() => groupEditsByFile(fileEdits, process.cwd()).length, [fileEdits]);

  const rows = useMemo<InspectorRow[]>(() => {
    if (activeTab === "diffs") return buildDiffRows(fileEdits, expandedFiles);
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
      setActiveTab(activeTab === "activity" ? "diffs" : "activity");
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
  }, { isActive });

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

      {activeTab === "activity" ? (
        <Split
          width={width}
          height={bodyHeight}
          ratio={0.44}
          minLeft={34}
          left={(lw) => (
            <Box flexDirection="column" width={lw} height={bodyHeight} overflow="hidden">
              {visible.map((row, idx) => {
                const globalIdx = clampedScroll + idx;
                const isSelected = globalIdx === clampedCursor;
                return (
                  <Box key={row.id} height={1} width={lw} overflow="hidden">
                    {row.render(isSelected, lw)}
                  </Box>
                );
              })}
              {Array.from({ length: padCount }).map((_, idx) => (
                <Box key={`insp_pad_${idx}`} height={1} width={lw} overflow="hidden">
                  <Text>{" ".repeat(lw)}</Text>
                </Box>
              ))}
            </Box>
          )}
          right={(rw, rh) => {
            const activeRow = clampedCursor >= 0 ? rows[clampedCursor] : undefined;
            if (activeRow?.renderDetail) {
              return activeRow.renderDetail(rw, rh);
            }
            return (
              <Lines height={rh}>
                <Text color={theme.muted}>Select a step or tool on the left to inspect its details.</Text>
              </Lines>
            );
          }}
        />
      ) : (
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
      )}

      <Box height={1} width={width} justifyContent="space-between" overflow="hidden">
        <Text color={theme.muted}>
          {activeTab === "activity"
            ? "1-2 tabs  ·  ↑/↓ move  ·  enter full output  ·  c collapse  ·  ← back"
            : "1-2 tabs  ·  ↑/↓ move  ·  space inline  ·  enter full page  ·  c collapse  ·  ← back"}
        </Text>
        <Text color={theme.muted}>
          {maxScroll > 0 ? `${clampedScroll + 1}/${maxScroll + 1}` : ""}
        </Text>
      </Box>
    </Box>
  );
}
