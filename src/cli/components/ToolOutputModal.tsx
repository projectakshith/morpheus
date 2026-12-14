import React, { useMemo, useState, useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { Modal } from "./ui/kit";
import { theme } from "../theme";
import { glyphs } from "../glyphs";
import { getLangFromPath, highlightCode } from "../highlight";
import { sanitizeOutputLine } from "../../display/cells";
import { toolOutputRows } from "./toolOutputView";
import { getToolGlyph } from "./activity/buildActivityLines";
import type { ThreadStep } from "../../core/thread";

export interface ToolOutputModalProps {
  step: ThreadStep;
  width: number;
  height: number;
  onClose: () => void;
  externalOffset?: number;
  onScrollChange?: (offset: number) => void;
}

function copyToClipboard(text: string): void {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${encoded}\x07`);
}

export function ToolOutputModal({
  step,
  width,
  height,
  onClose,
  externalOffset,
  onScrollChange,
}: ToolOutputModalProps) {
  const output = step.output ?? step.outputPreview?.join("\n") ?? "(no output)";
  const safeOutput = useMemo(
    () => output.replace(/\r\n/g, "\n").split("\n").map(sanitizeOutputLine).join("\n"),
    [output],
  );
  const lines = useMemo(() => toolOutputRows(step, Math.max(20, width - 10)), [step, width]);
  const [internalOffset, setInternalOffset] = useState(0);
  const [copied, setCopied] = useState(false);

  const offset = externalOffset !== undefined ? externalOffset : internalOffset;
  useEffect(() => {
    const maximum = Math.max(0, lines.length - Math.max(4, height - 6));
    if (offset > maximum) {
      setInternalOffset(maximum);
      onScrollChange?.(maximum);
    }
  }, [offset, lines.length, height, onScrollChange]);
  const updateOffset = (newVal: number) => {
    const clamped = Math.min(Math.max(0, lines.length - Math.max(1, height - 7)), Math.max(0, newVal));
    setInternalOffset(clamped);
    onScrollChange?.(clamped);
  };

  const filePath = typeof step.args?.filePath === "string"
    ? step.args.filePath
    : typeof step.args?.path === "string" ? step.args.path : "";
  let language = filePath ? getLangFromPath(filePath) : "";
  if (!language && typeof step.args?.command === "string") {
    const tokens = step.args.command.match(/[^\s"'`;|&<>]+/g) ?? [];
    for (let i = tokens.length - 1; i >= 0; i--) {
      const detected = getLangFromPath(tokens[i]);
      if (detected) {
        language = detected;
        break;
      }
    }
  }
  if (!language) {
    try {
      JSON.parse(output);
      language = "json";
    } catch {
      if (/\b(?:import|export|const|let|function|class|interface|type|public|private|return)\b/.test(output)) {
        language = "typescript";
      } else if (/\b(?:def|elif|except|lambda)\b/.test(output)) {
        language = "python";
      }
    }
  }

  useInput((input, key) => {
    if (key.escape || key.leftArrow || input === "q") {
      onClose();
      return;
    }
    if (key.upArrow || input === "k") {
      updateOffset(offset - 1);
      return;
    }
    if (key.downArrow || input === "j") {
      updateOffset(offset + 1);
      return;
    }
    if (key.pageUp) {
      updateOffset(offset - Math.max(1, height - 8));
      return;
    }
    if (key.pageDown) {
      updateOffset(offset + Math.max(1, height - 8));
      return;
    }
    if (input.toLowerCase() === "c") {
      copyToClipboard(safeOutput);
      setCopied(true);
    }
  });

  const toolIcon = getToolGlyph(step.name || "");
  const durationStr = step.durationMs ? ` · ${step.durationMs}ms` : "";
  const exitMatch = step.outputSummary?.match(/exit (\d+)/i) ?? step.output?.match(/exit code (\d+)/i);
  const exitStr = exitMatch ? ` · exit ${exitMatch[1]}` : "";
  const statusLabel = step.isRunning
    ? `${glyphs.running || "◌"} running`
    : step.isError
    ? `${glyphs.error || "✖"} failed${exitStr}${durationStr}`
    : `${glyphs.success || "✔"} complete${exitStr}${durationStr}`;

  return (
    <Modal
      icon={toolIcon}
      title={step.name === "markdown_preview" ? filePath || "Markdown preview" : step.name ?? "tool"}
      context={`[ ${statusLabel} ]`}
      hints={[
        { keys: "↑↓ / wheel", label: "scroll" },
        { keys: "pgup/pgdn", label: "page" },
        { keys: "c", label: copied ? "copied!" : "copy all" },
        { keys: "← / esc", label: "back" },
      ]}
      width={width}
      height={height}
    >
      {({ width: innerWidth, height: innerHeight }) => {
        const visible = lines.slice(offset, offset + innerHeight);
        return (
          <Box flexDirection="column" width={innerWidth} height={innerHeight} overflow="hidden">
            {visible.map((line, index) => {
              if (line.kind === "section") {
                const label = line.text.startsWith("REQUEST") ? "Request arguments" : line.text.replace("RESPONSE", "Result");
                return <Box key={offset + index} height={1} flexDirection="column" flexShrink={0} overflow="hidden">
                  <Text color={line.text.includes("failed") ? theme.error : theme.accentBright} bold>{label}</Text>
                </Box>;
              }
              if (line.kind === "key") {
                return <Box key={offset + index} height={1} overflow="hidden">
                  <Text wrap="truncate-end"><Text color={theme.subheading}>{line.text}</Text><Text color={theme.text}>{line.value}</Text></Text>
                </Box>;
              }
              const isErr = line.kind === "error";
              const shouldHighlight = line.kind === "code" || (line.kind !== "markdown" && language);
              const content = shouldHighlight && language && !isErr ? highlightCode(line.text, language) : line.text;
              return <Box key={offset + index} height={1} overflow="hidden">
                <Text color={isErr ? theme.error : theme.text} wrap="truncate-end">{content || " "}</Text>
              </Box>;
            })}
            {Array.from({ length: Math.max(0, innerHeight - visible.length) }, (_, index) => (
              <Box key={`pad_${index}`} height={1}>
                <Text>{" ".repeat(innerWidth)}</Text>
              </Box>
            ))}
          </Box>
        );
      }}
    </Modal>
  );
}
