import React from "react";
import path from "node:path";
import { Box, Text } from "ink";
import Spinner from "ink-spinner";
import type { FeedLine, Thread, ThreadStep } from "../types";
import { MarkdownFormatter } from "../format";
import { wrapLine, visibleLength } from "../utils/text";
import { buildHeroFeedLines, type HeroParallax } from "./MatrixIntro";
import { CyberPulse, OscillatingTiltedBar, TiltedLoadingBar } from "./CyberPulse";
import { theme } from "../theme";
import { glyphs, MORPHEUS_MARK } from "../glyphs";
import { cellWidth, truncateCells } from "../../display/cells";
import { describeStep } from "../../display/describeStep";
import { applyTrail } from "../effects/streamReveal";
import { markdownArtifactPaths } from "../markdownArtifacts";

export interface BuildFeedOptions {
  threads: Thread[];
  leftWidth: number;
  feedHeight: number;
  maxLineWidth: number;
  expandedThinkingIds?: Set<string>;
  collapsedThinkingIds?: Set<string>;
  selectedToolId?: string | null;
  matrixQuote?: string;
  heroTick?: number;
  heroParallax?: HeroParallax;
  elapsedSeconds?: number;
  model?: string;
  streamReveal?: {
    threadId: string;
    text: string;
    glow: number;
    random?: () => number;
  };
}

function toRel(filePath: string, cwd: string = process.cwd()): string {
  if (path.isAbsolute(filePath)) {
    const rel = path.relative(cwd, filePath);
    return rel.startsWith("..") ? filePath : rel;
  }
  return filePath;
}

export function getCoolActionLabel(step?: ThreadStep, cwd: string = process.cwd()): string {
  if (!step) {
    return "cooking...";
  }

  const rawMs = step.isRunning
    ? (step.startTime ? Date.now() - step.startTime : (step.durationMs || 0))
    : (step.durationMs || 0);
  const sec = (rawMs / 1000).toFixed(1);
  const timeSuffix = step.isRunning ? ` (${sec}s)...` : ` (${sec}s)`;

  if (step.type === "thinking") {
    return `thinking rn${timeSuffix}`;
  }

  const name = step.name || "";
  const args = step.args || {};

  switch (name) {
    case "grep_code":
    case "grepCode": {
      const pattern = typeof args.pattern === "string" ? args.pattern : "";
      const cleanPat = pattern.length > 20 ? `${pattern.slice(0, 18)}…` : pattern;
      return cleanPat
        ? `searching for "${cleanPat}"${timeSuffix}`
        : `searching code${timeSuffix}`;
    }

    case "read_file": {
      const fp = typeof args.filePath === "string" ? toRel(args.filePath, cwd) : "";
      const cleanFp = fp.length > 26 ? `${fp.slice(0, 24)}…` : fp;
      return cleanFp
        ? `reading: ${cleanFp}${timeSuffix}`
        : `reading file${timeSuffix}`;
    }

    case "write_file": {
      const fp = typeof args.filePath === "string" ? toRel(args.filePath, cwd) : "";
      const cleanFp = fp.length > 26 ? `${fp.slice(0, 24)}…` : fp;
      return cleanFp
        ? `writing: ${cleanFp}${timeSuffix}`
        : `writing file${timeSuffix}`;
    }

    case "edit_file": {
      const fp = typeof args.filePath === "string" ? toRel(args.filePath, cwd) : "";
      const cleanFp = fp.length > 26 ? `${fp.slice(0, 24)}…` : fp;
      return cleanFp
        ? `editing: ${cleanFp}${timeSuffix}`
        : `editing file${timeSuffix}`;
    }

    case "bash": {
      let cmd = typeof args.command === "string" ? args.command.trim() : "";
      if (cmd.startsWith(`cd ${cwd} && `)) cmd = cmd.slice(`cd ${cwd} && `.length);
      else if (cmd.startsWith(`cd "${cwd}" && `)) cmd = cmd.slice(`cd "${cwd}" && `.length);
      const cleanCmd = cmd.length > 24 ? `${cmd.slice(0, 22)}…` : cmd;
      return cleanCmd
        ? `running: ${cleanCmd}${timeSuffix}`
        : `running command${timeSuffix}`;
    }

    case "list_dir":
    case "listDir": {
      const dp = typeof args.dirPath === "string" ? toRel(args.dirPath, cwd) : "";
      const cleanDp = dp.length > 24 ? `${dp.slice(0, 22)}…` : dp;
      return cleanDp
        ? `looking through: ${cleanDp}${timeSuffix}`
        : `checking folders${timeSuffix}`;
    }

    case "outline_code":
    case "outlineCode": {
      const fp = typeof args.filePath === "string" ? toRel(args.filePath, cwd) : "";
      const cleanFp = fp.length > 24 ? `${fp.slice(0, 22)}…` : fp;
      return cleanFp
        ? `peeking at: ${cleanFp}${timeSuffix}`
        : `inspecting code${timeSuffix}`;
    }

    case "http_request": {
      const url = typeof args.url === "string" ? args.url : "";
      const cleanUrl = url.length > 24 ? `${url.slice(0, 22)}…` : url;
      return cleanUrl
        ? `pinging: ${cleanUrl}${timeSuffix}`
        : `pinging link${timeSuffix}`;
    }

    case "http_probe": {
      const url = typeof args.url === "string" ? args.url : "";
      const cleanUrl = url.length > 24 ? `${url.slice(0, 22)}…` : url;
      return cleanUrl
        ? `probing: ${cleanUrl}${timeSuffix}`
        : `probing link${timeSuffix}`;
    }

    case "security_state": {
      const action = typeof args.action === "string" ? args.action.replace(/_/g, " ") : "ledger";
      return `ledger: ${action}${timeSuffix}`;
    }

    case "uplink_search": {
      const query = typeof args.query === "string" ? args.query : "";
      const cleanQuery = query.length > 24 ? `${query.slice(0, 22)}…` : query;
      return cleanQuery
        ? `uplink search: ${cleanQuery}${timeSuffix}`
        : `searching web${timeSuffix}`;
    }

    case "uplink_browse": {
      const action = typeof args.action === "string" ? args.action : "browse";
      const target = typeof args.url === "string" ? args.url : args.ref ? `[${args.ref}]` : "";
      const cleanTarget = target.length > 20 ? `${target.slice(0, 18)}…` : target;
      return cleanTarget
        ? `uplink ${action}: ${cleanTarget}${timeSuffix}`
        : `browsing web${timeSuffix}`;
    }

    case "load_skill": {
      const skillName = typeof args.name === "string" ? args.name : "";
      return skillName
        ? `loading: ${skillName}${timeSuffix}`
        : `loading skill${timeSuffix}`;
    }

    case "record_finding": {
      const topic = typeof args.topic === "string" ? args.topic : "";
      const cleanTopic = topic.length > 22 ? `${topic.slice(0, 20)}…` : topic;
      return cleanTopic
        ? `noting down: ${cleanTopic}${timeSuffix}`
        : `taking notes${timeSuffix}`;
    }

    default: {
      return `running: ${name || "something"}${timeSuffix}`;
    }
  }
}

function pushNoteLines(
  lines: FeedLine[],
  threadId: string,
  step: ThreadStep,
  withSpacer: boolean,
  leftWidth: number,
  maxLineWidth: number
): void {
  if (withSpacer) {
    lines.push({
      id: `${step.id}_note_spacer`,
      threadId,
      stepId: step.id,
      node: <Text>{" ".repeat(leftWidth)}</Text>,
    });
  }

  const formatter = new MarkdownFormatter(Math.max(10, maxLineWidth - 2));
  const formatted = [
    ...(step.content || "").split("\n").flatMap((raw) => formatter.processLine(raw)),
    ...formatter.flush(),
  ];
  const wrapped = formatted.flatMap((line) => formatter.isTableRow(line) ? [line] : wrapLine(line, Math.max(10, maxLineWidth - 2)));

  wrapped.forEach((wLine, idx) => {
    const prefix = idx === 0 ? "  › " : "    ";
    const pad = Math.max(0, leftWidth - prefix.length - visibleLength(wLine));
    lines.push({
      id: `${step.id}_note_${idx}`,
      threadId,
      stepId: step.id,
      node: (
        <Text wrap="truncate-end">
          <Text color={theme.accent}>{prefix}</Text>
          <Text color={theme.secondary}>{wLine}</Text>
          {" ".repeat(pad)}
        </Text>
      ),
    });
  });
}

export function buildThreadFeedLines({
  threads,
  leftWidth,
  feedHeight,
  maxLineWidth,
  expandedThinkingIds,
  collapsedThinkingIds,
  selectedToolId,
  matrixQuote,
  heroTick,
  heroParallax,
  model,
  streamReveal,
}: BuildFeedOptions): FeedLine[] {
  const lines: FeedLine[] = [];

  if (threads.length === 0) {
    lines.push(...buildHeroFeedLines(leftWidth, feedHeight, matrixQuote, heroTick, heroParallax));
  } else {
    lines.push({
      id: "feed_top_pad",
      threadId: "intro",
      node: <Text>{" ".repeat(leftWidth)}</Text>,
    });
  }

  threads.forEach((thread, tIdx) => {
    const turnStartIdx = lines.length;
    const promptLines = thread.prompt.split("\n");
    promptLines.forEach((pLine, pIdx) => {
      const wrapped = wrapLine(pLine, Math.max(10, maxLineWidth - 4));
      wrapped.forEach((wLine, wIdx) => {
        const isFirst = pIdx === 0 && wIdx === 0;
        const leftGutter = isFirst ? "┃ " : "┃ ";
        const visLen = visibleLength(leftGutter) + visibleLength(wLine);
        const pad = Math.max(0, leftWidth - visLen);
        lines.push({
          id: `${thread.id}_prompt_${lines.length}`,
          threadId: thread.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.accentBright}>{leftGutter}</Text>
              <Text color={theme.text} bold>{wLine.split(/(\[image \d+\])/g).map((part, partIndex) =>
                /^\[image \d+\]$/.test(part)
                  ? <Text key={partIndex} backgroundColor="#123b25" color="#a7f3b4" bold>{` ▣ ${part.slice(1, -1)} `}</Text>
                  : part
              )}</Text>
              {" ".repeat(pad)}
            </Text>
          ),
        });
      });
    });

    const timelineSteps = thread.steps.filter((s) => s.type === "thinking" || s.type === "note");
    const thinkingSteps = timelineSteps.filter((s) => s.type === "thinking");
    const toolSteps = thread.steps.filter((s) => s.type === "tool");
    const isThreadRunning = thread.status === "running";
    const activeToolStep = isThreadRunning ? toolSteps.find((s) => s.isRunning) : undefined;
    const hasFollowingContent =
      timelineSteps.length > 0 ||
      Boolean(activeToolStep) ||
      Boolean(thread.response) ||
      Boolean(thread.isStreaming) ||
      thread.status === "running" ||
      thread.status === "queued";

    if (hasFollowingContent) {
      lines.push({
        id: `${thread.id}_prompt_spacer`,
        threadId: thread.id,
        node: (
          <Text>
            {" ".repeat(leftWidth)}
          </Text>
        ),
      });
    }

    // Completed thoughts, notes, and tools render sequentially in thread.steps order;
    // the live running thought (if any) always sits at the bottom.
    const runningThinking = isThreadRunning ? thinkingSteps.find((s) => s.isRunning) : undefined;
    const useMarginTools = leftWidth >= 110;
    const sequentialSteps = thread.steps.filter(
      (s) =>
        (s.type === "thinking" && s !== runningThinking) ||
        s.type === "note" ||
        (!useMarginTools && s.type === "tool" && s.name !== "task_state")
    );
    const visibleTools = toolSteps.filter((s) => s.name !== "task_state");

    sequentialSteps.forEach((step, seqIdx) => {
      const prevStep = seqIdx > 0 ? sequentialSteps[seqIdx - 1] : undefined;
      // Add a 1-line spacer when switching between different step types (keeping consecutive tools tight)
      if (prevStep && prevStep.type !== step.type && step.type !== "note") {
        lines.push({
          id: `${step.id}_type_spacer`,
          threadId: thread.id,
          stepId: step.id,
          node: <Text>{" ".repeat(leftWidth)}</Text>,
        });
      }

      if (step.type === "thinking") {
        const rawMs = step.durationMs || 0;
        const sec = (rawMs / 1000).toFixed(1);
        const isExpanded = expandedThinkingIds
          ? expandedThinkingIds.has(step.id)
          : collapsedThinkingIds
          ? !collapsedThinkingIds.has(step.id)
          : false;

        if (!isExpanded) {
          let glimpse = "";
          if (step.content) {
            const firstLine = step.content
              .trim()
              .split("\n")[0]
              ?.replace(/^#+\s*/, "")
              ?.replace(/[`*_]/g, "")
              ?.trim();
            if (firstLine) {
              glimpse = firstLine.length > 42 ? `${firstLine.slice(0, 41)}…` : firstLine;
            }
          }
          const label = `  ◇ thought (${sec}s)`;
          const glimpsePart = glimpse ? ` · "${glimpse}"` : "";
          const hint = "  [tab]";
          const pad = Math.max(0, leftWidth - visibleLength(label) - visibleLength(glimpsePart) - visibleLength(hint));
          lines.push({
            id: `${step.id}_think_summary`,
            threadId: thread.id,
            stepId: step.id,
            node: (
              <Text wrap="truncate-end">
                <Text color={theme.muted}>{label}</Text>
                {glimpsePart ? <Text color={theme.muted} italic>{glimpsePart}</Text> : null}
                <Text color={theme.border}>{hint}</Text>
                {" ".repeat(pad)}
              </Text>
            ),
          });
          return;
        }

        const tag = `  ◆ thought (${sec}s)`;
        const togglePart = "  [tab]";
        const pad = Math.max(0, leftWidth - visibleLength(tag) - visibleLength(togglePart));
        lines.push({
          id: `${step.id}_think_hdr`,
          threadId: thread.id,
          stepId: step.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.secondary}>{tag}</Text>
              <Text color={theme.border}>{togglePart}</Text>
              {" ".repeat(pad)}
            </Text>
          ),
        });

        if (step.content) {
          const rawThinkLines = step.content.trim().split("\n");
          const cappedLines = rawThinkLines.slice(-10);
          const hiddenCount = rawThinkLines.length - cappedLines.length;
          if (hiddenCount > 0) {
            const hidText = `  │ ... [${hiddenCount} earlier lines · click or /thinking for full]`;
            lines.push({
              id: `${step.id}_think_hidden`,
              threadId: thread.id,
              stepId: step.id,
              thinkingThreadId: thread.id,
              node: (
                <Text wrap="truncate-end">
                  <Text color={theme.borderSubtle}>{hidText}</Text>
                  {" ".repeat(Math.max(0, leftWidth - visibleLength(hidText)))}
                </Text>
              ),
            });
          }
          cappedLines.forEach((rLine) => {
            const wrapped = wrapLine(rLine, Math.max(10, maxLineWidth - 4));
            wrapped.forEach((wLine) => {
              const leftGutter = "  │ ";
              const padLine = Math.max(0, leftWidth - visibleLength(leftGutter) - visibleLength(wLine));
              lines.push({
                id: `${step.id}_think_${lines.length}`,
                threadId: thread.id,
                stepId: step.id,
                node: (
                  <Text wrap="truncate-end">
                    <Text color={theme.borderSubtle}>{leftGutter}</Text>
                    <Text color={theme.muted} italic>{wLine}</Text>
                    {" ".repeat(padLine)}
                  </Text>
                ),
              });
            });
          });
        }
        return;
      }

      if (step.type === "note") {
        pushNoteLines(lines, thread.id, step, seqIdx > 0, leftWidth, maxLineWidth);
        return;
      }

      const described = describeStep(step, process.cwd());
      const verb = described.kind === "quiet" ? described.item.verb : described.card.verb;
      const target = described.kind === "quiet" ? described.item.target : described.card.target;
      const failed = described.kind === "quiet" ? described.item.failed : described.card.failed;
      const isEdit = described.kind === "card" && described.card.added !== undefined;
      const result =
        described.kind === "quiet"
          ? described.item.result
          : described.card.failed
          ? "failed"
          : described.card.added !== undefined
          ? `+${described.card.added} −${described.card.removed ?? 0}`
          : described.card.status;

      const vLow = verb.toLowerCase();
      const icon = step.isRunning
        ? "●"
        : failed
        ? "✕"
        : vLow.includes("read") || vLow.includes("view")
        ? "◫"
        : vLow.includes("search") || vLow.includes("grep") || vLow.includes("find") || vLow.includes("list")
        ? "⌕"
        : isEdit || vLow.includes("edit") || vLow.includes("write")
        ? "✎"
        : "▸";
      const iconColor = step.isRunning
        ? theme.accentBright
        : failed
        ? theme.error
        : isEdit
        ? theme.secondary
        : theme.muted;

      const isSelected = selectedToolId === step.id;
      const actionLabel = isSelected
        ? isEdit
          ? "[ctrl+o] diff "
          : "[ctrl+o] preview "
        : isEdit
        ? "→ diff "
        : "→ preview ";

      const lead = `  ${icon} `;
      const resultPart = result ? ` · ${result}` : "";
      const maxBody = Math.max(12, leftWidth - visibleLength(lead) - visibleLength(actionLabel) - 2);
      const bodyText = truncateCells(`${verb} ${target}${resultPart}`, maxBody);
      const padRow = Math.max(
        1,
        leftWidth - visibleLength(lead) - visibleLength(bodyText) - visibleLength(actionLabel)
      );
      const rowBg = isSelected ? theme.bgUser : undefined;

      lines.push({
        id: `${thread.id}_tool_${step.id}`,
        threadId: thread.id,
        stepId: step.id,
        toolModalId: step.id,
        node: (
          <Text wrap="truncate-end" backgroundColor={rowBg}>
            <Text color={iconColor}>{lead}</Text>
            <Text color={isSelected ? theme.accentBright : failed ? theme.error : theme.muted}>
              {bodyText}
            </Text>
            {" ".repeat(padRow)}
            <Text color={isSelected ? theme.accentBright : theme.border}>{actionLabel}</Text>
          </Text>
        ),
      });
    });

    // Live running thought always sits at the bottom after completed notes/tools
    if (runningThinking && !activeToolStep) {
      if (sequentialSteps.length > 0) {
        lines.push({
          id: `${runningThinking.id}_live_spacer`,
          threadId: thread.id,
          stepId: runningThinking.id,
          node: <Text>{" ".repeat(leftWidth)}</Text>,
        });
      }
      const rawMs = runningThinking.startTime ? Date.now() - runningThinking.startTime : (runningThinking.durationMs || 0);
      const sec = (rawMs / 1000).toFixed(1);
      const isLiveExpanded = expandedThinkingIds ? expandedThinkingIds.has(runningThinking.id) : false;

      if (!isLiveExpanded) {
        let preview = "";
        if (runningThinking.content) {
          const lastLine = runningThinking.content.trim().split("\n").pop()?.replace(/^#+\s*/, "")?.replace(/[`*_]/g, "")?.trim();
          if (lastLine) preview = lastLine.length > 48 ? ` · "${lastLine.slice(0, 47)}…"` : ` · "${lastLine}"`;
        }
        const scanWidth = 8;
        const label = `thinking (${sec}s)${preview}`;
        const usedLen = 2 + scanWidth + 2 + visibleLength(label);
        lines.push({
          id: `${runningThinking.id}_think_scanner`,
          threadId: thread.id,
          stepId: runningThinking.id,
          node: (
            <Text wrap="truncate-end">
              {"  "}
              <OscillatingTiltedBar width={scanWidth} label={label} />
              {" ".repeat(Math.max(0, leftWidth - usedLen))}
            </Text>
          ),
        });
      } else {
        const tag = `  ◆ thinking (${sec}s) · live`;
        lines.push({
          id: `${runningThinking.id}_think_hdr`,
          threadId: thread.id,
          stepId: runningThinking.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.accentBright}>{tag}</Text>
              {" ".repeat(Math.max(0, leftWidth - visibleLength(tag)))}
            </Text>
          ),
        });
        if (runningThinking.content) {
          const cappedLines = runningThinking.content.trim().split("\n").slice(-8);
          cappedLines.forEach((rLine) => {
            const wrapped = wrapLine(rLine, Math.max(10, maxLineWidth - 4));
            wrapped.forEach((wLine) => {
              const leftGutter = "  │ ";
              const padLine = Math.max(0, leftWidth - visibleLength(leftGutter) - visibleLength(wLine));
              lines.push({
                id: `${runningThinking.id}_think_${lines.length}`,
                threadId: thread.id,
                stepId: runningThinking.id,
                node: (
                  <Text wrap="truncate-end">
                    <Text color={theme.borderSubtle}>{leftGutter}</Text>
                    <Text color={theme.muted} italic>{wLine}</Text>
                    {" ".repeat(padLine)}
                  </Text>
                ),
              });
            });
          });
        }
      }
    }

    if (thread.response || thread.isStreaming) {
      if (timelineSteps.length > 0 || visibleTools.length > 0) {
        lines.push({
          id: `${thread.id}_asst_spacer`,
          threadId: thread.id,
          node: (
            <Text>
              {" ".repeat(leftWidth)}
            </Text>
          ),
        });
      }

      const brand = `  ${MORPHEUS_MARK} morpheus`;
      const turnModel = thread.model || model;
      const modelLabel = turnModel ? truncateCells(turnModel, Math.max(0, leftWidth - visibleLength(brand) - 4)) : "";
      const padHdr = Math.max(1, leftWidth - visibleLength(brand) - visibleLength(modelLabel) - 1);
      lines.push({
        id: `${thread.id}_asst_hdr`,
        threadId: thread.id,
        node: (
          <Text wrap="truncate-end">
            <Text color={theme.accentBright} bold>
              {brand}
            </Text>
            {" ".repeat(padHdr)}
            <Text color={theme.muted}>{modelLabel}</Text>
            <Text> </Text>
          </Text>
        ),
      });

      const reveal = streamReveal?.threadId === thread.id ? streamReveal : undefined;
      const responseWidth = Math.max(10, Math.min(88, maxLineWidth - 4));
      const formatter = new MarkdownFormatter(Math.max(10, leftWidth - 4));
      const rawLines = (reveal ? reveal.text : thread.response).split("\n");
      const formattedLines: string[] = [];
      for (const raw of rawLines) {
        formattedLines.push(...formatter.processLine(raw));
      }
      formattedLines.push(...formatter.flush());

      const wrappedLines = formattedLines.flatMap((mLine) =>
        formatter.isDiagramRow(mLine) || formatter.isTableRow(mLine) ? [mLine] : wrapLine(mLine, responseWidth)
      );
      if (reveal && reveal.glow > 0) {
        let tail = wrappedLines.length - 1;
        while (tail > 0 && visibleLength(wrappedLines[tail]) === 0) tail--;
        if (tail >= 0 && !formatter.isDiagramRow(wrappedLines[tail])) {
          wrappedLines[tail] = applyTrail(wrappedLines[tail], reveal.glow, {
            deep: theme.accent,
            bright: theme.accentBright,
            settled: theme.text,
          }, { scramble: reveal.random ?? Math.random });
        }
      }

      wrappedLines.forEach((wLine) => {
        const vis = visibleLength(wLine);
        if (vis === 0) {
          lines.push({
            id: `${thread.id}_asst_line_${lines.length}`,
            threadId: thread.id,
            node: (
              <Text wrap="truncate-end">
                {" ".repeat(leftWidth)}
              </Text>
            ),
          });
          return;
        }
        const visLen = 2 + vis;
        const pad = Math.max(0, leftWidth - visLen);
        lines.push({
          id: `${thread.id}_asst_line_${lines.length}`,
          threadId: thread.id,
          diagramSource: formatter.diagramSource(wLine),
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.text}>  {wLine}</Text>
              {" ".repeat(pad)}
            </Text>
          ),
        });
      });
    }

    if (!thread.isStreaming && thread.status !== "running") {
      for (const filePath of markdownArtifactPaths(thread.response)) {
        lines.push({
          id: `${thread.id}_markdown_${filePath}`,
          threadId: thread.id,
          markdownArtifactPath: filePath,
          node: <Text color={theme.accentBright} underline wrap="truncate-end">{`  → Open ${filePath}`}</Text>,
        });
      }
    }

    // Discord-style Thread Pill + inline bordered file-edit box (like reference)
    if (!thread.isStreaming && toolSteps.length > 0 && thread.status !== "running") {
      lines.push({
        id: `${thread.id}_pill_spacer`,
        threadId: thread.id,
        node: <Text>{" ".repeat(leftWidth)}</Text>,
      });

      const editedStepPaths = toolSteps
        .filter((s) => (s.name === "edit_file" || s.name === "write_file") && typeof s.args?.filePath === "string")
        .map((s) => toRel(s.args!.filePath as string));
      const uniqueEdited = [...new Set(editedStepPaths)];

      if (uniqueEdited.length > 0) {
        const firstFile = uniqueEdited[0];
        const extra = uniqueEdited.length > 1 ? ` +${uniqueEdited.length - 1}` : "";
        const boxText = ` ${firstFile}${extra} `;
        const boxInnerW = Math.min(Math.max(20, boxText.length + 2), Math.max(20, leftWidth - 6));
        const fittedText = truncateCells(boxText, boxInnerW);
        const boxPad = " ".repeat(Math.max(0, boxInnerW - visibleLength(fittedText)));
        const trailPad = " ".repeat(Math.max(0, leftWidth - boxInnerW - 4));
        lines.push({
          id: `${thread.id}_edit_box_top`,
          threadId: thread.id,
          inspectThreadId: thread.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.border}>{"  ┌" + "─".repeat(boxInnerW) + "┐"}</Text>
              {trailPad}
            </Text>
          ),
        });
        lines.push({
          id: `${thread.id}_edit_box_mid`,
          threadId: thread.id,
          inspectThreadId: thread.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.border}>{"  │"}</Text>
              <Text color={theme.secondary}>{fittedText}{boxPad}</Text>
              <Text color={theme.border}>{"│"}</Text>
              {trailPad}
            </Text>
          ),
        });
        lines.push({
          id: `${thread.id}_edit_box_bot`,
          threadId: thread.id,
          inspectThreadId: thread.id,
          node: (
            <Text wrap="truncate-end">
              <Text color={theme.border}>{"  └" + "─".repeat(boxInnerW) + "┘"}</Text>
              {trailPad}
            </Text>
          ),
        });
      }

      const failedCount = toolSteps.filter((s) => s.isError).length;
      const editCount = toolSteps.filter((s) => s.name === "edit_file" || s.name === "write_file").length;
      let totalAdded = 0;
      let totalRemoved = 0;
      if (editCount > 0) {
        for (const step of toolSteps) {
          const described = describeStep(step, process.cwd());
          if (described.kind === "card" && described.card.added !== undefined) {
            totalAdded += described.card.added;
            totalRemoved += described.card.removed ?? 0;
          }
        }
      }
      const pillParts = [`${toolSteps.length} ${toolSteps.length === 1 ? "tool" : "tools"}`];
      if (editCount > 0) pillParts.push(`${editCount} ${editCount === 1 ? "edit" : "edits"}`);
      if (failedCount > 0) pillParts.push(`${failedCount} failed`);
      const leftPill = `  ↳ ${pillParts.join(" · ")}`;
      const hasDiffCounts = totalAdded > 0 || totalRemoved > 0;
      const diffPrefix = hasDiffCounts ? "  " : "";
      const addPart = hasDiffCounts ? `+${totalAdded}` : "";
      const remPart = hasDiffCounts ? ` −${totalRemoved}` : "";
      const rightPill = "→ inspect ";
      const padPill = Math.max(
        1,
        leftWidth -
          visibleLength(leftPill) -
          visibleLength(diffPrefix) -
          visibleLength(addPart) -
          visibleLength(remPart) -
          visibleLength(rightPill)
      );
      lines.push({
        id: `${thread.id}_thread_pill`,
        threadId: thread.id,
        inspectThreadId: thread.id,
        node: (
          <Text wrap="truncate-end">
            <Text color={theme.muted}>{leftPill}</Text>
            {hasDiffCounts ? (
              <>
                <Text>{diffPrefix}</Text>
                <Text color={theme.diffAdd}>{addPart}</Text>
                <Text color={theme.diffRemove}>{remPart}</Text>
              </>
            ) : null}
            {" ".repeat(padPill)}
            <Text color={theme.accent}>{rightPill}</Text>
          </Text>
        ),
      });
    }

    if (thread.status === "queued") {
      const queuedText = "  [queued behind active task · waiting for turn]";
      lines.push({
        id: `${thread.id}_queued_line`,
        threadId: thread.id,
        node: (
          <Text wrap="truncate-end">
            <Text color={theme.warning}>{queuedText}</Text>
            {" ".repeat(Math.max(0, leftWidth - visibleLength(queuedText)))}
          </Text>
        ),
      });
    } else if (thread.status === "running" && thread.retryState) {
      const remaining = Math.max(0, Math.ceil((thread.retryState.retryAt - Date.now()) / 1000));
      const rawErr = thread.retryState.error
        .replace(/^\[Upstream Error\]\s*/i, "")
        .replace(/^Upstream error \([^)]+\):\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
      const cleanErr = /<!doctype\s+html|<html/i.test(rawErr)
        ? `${rawErr.match(/^\[Operator HTTP \d+\]/)?.[0] ?? "Gateway"} temporary error (HTML error page)`
        : rawErr;
      const headText = `  ↻ retrying in ${remaining}s (attempt ${thread.retryState.attempt}) · esc to cancel`;
      lines.push({
        id: `${thread.id}_retry_head`,
        threadId: thread.id,
        node: (
          <Text wrap="truncate-end">
            <Text color={theme.diffRemove} bold>{headText}</Text>
            {" ".repeat(Math.max(0, leftWidth - visibleLength(headText)))}
          </Text>
        ),
      });
      if (cleanErr) {
        for (const [wIdx, wLine] of wrapLine(cleanErr, Math.max(16, maxLineWidth - 4)).slice(0, 4).entries()) {
          const errLine = `    ${wLine}`;
          lines.push({
            id: `${thread.id}_retry_err_${wIdx}`,
            threadId: thread.id,
            node: (
              <Text wrap="truncate-end">
                <Text color={theme.diffRemove}>{errLine}</Text>
                {" ".repeat(Math.max(0, leftWidth - visibleLength(errLine)))}
              </Text>
            ),
          });
        }
      }
    } else if (thread.status === "running") {
      const rawSec = ((Date.now() - (thread.startTime || Date.now())) / 1000).toFixed(1);

      if (activeToolStep || !runningThinking) {
        let activeLabel = "";
        if (activeToolStep) {
          activeLabel = getCoolActionLabel(activeToolStep);
        } else if (thread.steps.length === 0) {
          activeLabel = thread.stepCount && thread.stepCount > 1
            ? `thinking (${rawSec}s)...`
            : `cooking (${rawSec}s)...`;
        } else {
          activeLabel = `working on it (${rawSec}s)...`;
        }

        const lineId = `${thread.id}_thinking_indicator`;
        lines.push({
          id: lineId,
          threadId: thread.id,
          inspectThreadId: thread.id,
          node: (
            <Text wrap="truncate-end">
              {"  "}
              <OscillatingTiltedBar width={10} label={activeLabel} />
              {" ".repeat(Math.max(0, leftWidth - 14 - visibleLength(activeLabel)))}
            </Text>
          ),
        });
      }
    }

    if (useMarginTools && visibleTools.length > 0) {
      const marginW = Math.min(42, Math.max(24, leftWidth - maxLineWidth - 4));
      const recent = visibleTools.slice(-8);
      const notes: Array<{ text: string; color: string; stepId?: string }> = recent.map((step) => {
        const described = describeStep(step, process.cwd());
        const verb = described.kind === "quiet" ? described.item.verb : described.card.verb;
        const target = described.kind === "quiet" ? described.item.target : described.card.target;
        const result = described.kind === "quiet"
          ? described.item.result
          : described.card.failed
          ? "failed"
          : described.card.added !== undefined
          ? `+${described.card.added} −${described.card.removed ?? 0}`
          : described.card.status;
        const failed = described.kind === "quiet" ? described.item.failed : described.card.failed;
        const isSelected = selectedToolId === step.id;
        const mark = step.isRunning ? "●" : failed ? "✕" : "✓";
        const color = isSelected
          ? theme.accentBright
          : step.isRunning
          ? theme.accentBright
          : failed
          ? theme.error
          : theme.muted;
        const body = truncateCells(`${verb} ${target}${result ? ` · ${result}` : ""}`, marginW - 3);
        return { text: `${mark} ${body}`, color, stepId: step.id };
      });
      if (visibleTools.length > 8) {
        notes.push({
          text: `+${visibleTools.length - 8} more · → inspect`,
          color: theme.accent,
        });
      }
      while (lines.length - turnStartIdx < notes.length) {
        lines.push({
          id: `${thread.id}_margin_pad_${lines.length}`,
          threadId: thread.id,
          inspectThreadId: thread.id,
          node: <Text>{" ".repeat(leftWidth)}</Text>,
        });
      }
      for (let k = 0; k < notes.length; k++) {
        const rowIdx = turnStartIdx + k;
        const note = notes[k];
        if (rowIdx < lines.length) {
          const orig = lines[rowIdx];
          const noteText = `${truncateCells(note.text, marginW - 1)} `;
          const noteWidth = Math.min(marginW + 2, cellWidth(noteText) + 2);
          lines[rowIdx] = {
            ...orig,
            inspectThreadId: orig.inspectThreadId ?? thread.id,
            ...(note.stepId ? { toolModalId: note.stepId } : {}),
            node: (
              <Box position="relative" width={leftWidth} height={1} overflow="hidden">
                <Box width={leftWidth} height={1} overflow="hidden">
                  {orig.node}
                </Box>
                <Box position="absolute" right={0} width={noteWidth} height={1} backgroundColor={theme.bg} paddingLeft={2} overflow="hidden">
                  <Text color={note.color} wrap="truncate-start">{noteText}</Text>
                </Box>
              </Box>
            ),
          };
        }
      }
    }

    if (tIdx < threads.length - 1) {
      lines.push({
        id: `${thread.id}_spacer_1`,
        threadId: thread.id,
        node: (
          <Text>
            {" ".repeat(leftWidth)}
          </Text>
        ),
      });
      lines.push({
        id: `${thread.id}_spacer_2`,
        threadId: thread.id,
        node: (
          <Text>
            {" ".repeat(leftWidth)}
          </Text>
        ),
      });
    }
  });

  return lines;
}
