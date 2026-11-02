import React, { useMemo, useState } from "react";
import { Box, Text, useInput } from "ink";
import { Modal } from "./ui/kit";
import { theme } from "../theme";
import { getLangFromPath, highlightCode } from "../highlight";
import { sanitizeOutputLine } from "../../display/cells";
import { toolOutputRows } from "./toolOutputView";
import type { ThreadStep } from "../../core/thread";

export interface ToolOutputModalProps {
  step: ThreadStep;
  width: number;
  height: number;
  onClose: () => void;
}

function copyToClipboard(text: string): void {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${encoded}\x07`);
}

export function ToolOutputModal({ step, width, height, onClose }: ToolOutputModalProps) {
  const output = step.output ?? step.outputPreview?.join("\n") ?? "(no output)";
  const safeOutput = useMemo(
    () => output.replace(/\r\n/g, "\n").split("\n").map(sanitizeOutputLine).join("\n"),
    [output],
  );
  const lines = useMemo(() => toolOutputRows(step, Math.max(20, width - 10)), [step, width]);
  const [offset, setOffset] = useState(0);
  const [copied, setCopied] = useState(false);
  const filePath = typeof step.args?.filePath === "string"
    ? step.args.filePath
    : typeof step.args?.path === "string" ? step.args.path : "";
  let language = filePath ? getLangFromPath(filePath) : "";
  if (!language) {
    try {
      JSON.parse(output);
      language = "json";
    } catch {
      // Most command output is plain text; only apply syntax colors when it is clearly code or JSON.
    }
  }

  useInput((input, key) => {
    if (key.escape || input === "q") {
      onClose();
      return;
    }
    if (key.upArrow || input === "k") {
      setOffset((value) => Math.max(0, value - 1));
      return;
    }
    if (key.downArrow || input === "j") {
      setOffset((value) => Math.min(Math.max(0, lines.length - Math.max(1, height - 7)), value + 1));
      return;
    }
    if (key.pageUp) {
      setOffset((value) => Math.max(0, value - Math.max(1, height - 8)));
      return;
    }
    if (key.pageDown) {
      setOffset((value) => Math.min(Math.max(0, lines.length - Math.max(1, height - 7)), value + Math.max(1, height - 8)));
      return;
    }
    if (input.toLowerCase() === "c") {
      copyToClipboard(safeOutput);
      setCopied(true);
    }
  });

  return (
    <Modal
      title={`${step.isError ? "failed" : "tool output"} · ${step.name ?? "tool"}`}
      context={step.isRunning ? "running" : step.isError ? "failed" : "complete"}
      hints={[
        { keys: "↑↓ / pgup pgdn", label: "scroll" },
        { keys: "c", label: copied ? "copied" : "copy all" },
        { keys: "esc", label: "close" },
      ]}
      width={width}
      height={height}
    >
      {({ width: innerWidth, height: innerHeight }) => {
        const visible = lines.slice(offset, offset + innerHeight);
        return (
          <Box flexDirection="column" width={innerWidth} height={innerHeight} overflow="hidden" backgroundColor={theme.bg}>
            {visible.map((line, index) => (
              <Box key={`${offset + index}`} height={1} overflow="hidden" backgroundColor={theme.bg}>
                {line.kind === "section" ? (
                  <Text wrap="truncate-end" color={line.text.includes("failed") ? theme.error : theme.accentBright} bold>
                    {` ${line.text} ${"─".repeat(Math.max(0, innerWidth - line.text.length - 2))}`}
                  </Text>
                ) : line.kind === "key" ? (
                  <Text wrap="truncate-end">
                    <Text color={theme.accent} bold>{`  ${line.text}`}</Text>
                    <Text color={theme.text}>{line.value}</Text>
                  </Text>
                ) : (
                  <Text wrap="truncate-end" color={line.kind === "error" ? theme.error : language ? undefined : theme.text}>
                    {`  ${language && line.kind !== "error" ? highlightCode(line.text, language) : line.text}`}
                  </Text>
                )}
              </Box>
            ))}
            {Array.from({ length: Math.max(0, innerHeight - visible.length) }, (_, index) => (
              <Box key={`pad_${index}`} height={1}>
                <Text backgroundColor={theme.bg}> </Text>
              </Box>
            ))}
          </Box>
        );
      }}
    </Modal>
  );
}
