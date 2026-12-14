import React, { useMemo, useState, useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { Modal } from "./ui/kit";
import { theme } from "../theme";
import { sanitizeOutputLine } from "../../display/cells";
import { wrapLine } from "../utils/text";
import type { Thread } from "../../core/thread";

export interface ThinkingModalProps {
  thread: Thread;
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

export function ThinkingModal({
  thread,
  width,
  height,
  onClose,
  externalOffset,
  onScrollChange,
}: ThinkingModalProps) {
  const thinkSteps = useMemo(
    () => thread.steps.filter((s) => s.type === "thinking" && s.content?.trim()),
    [thread.steps]
  );

  const combinedText = useMemo(() => {
    if (thinkSteps.length === 0) return "(no reasoning recorded for this turn)";
    if (thinkSteps.length === 1) return thinkSteps[0].content!.trim();
    return thinkSteps
      .map((s, idx) => `── segment ${idx + 1} ──\n${s.content!.trim()}`)
      .join("\n\n");
  }, [thinkSteps]);

  const lines = useMemo(() => {
    const contentWidth = Math.max(20, width - 8);
    const out: Array<{ text: string; isDivider: boolean }> = [];
    for (const rawLine of combinedText.replace(/\r\n/g, "\n").split("\n")) {
      const clean = sanitizeOutputLine(rawLine);
      const isDivider = /^── segment \d+ ──$/.test(clean.trim());
      if (!clean) {
        out.push({ text: "", isDivider: false });
        continue;
      }
      for (const wrapped of wrapLine(clean, contentWidth)) {
        out.push({ text: wrapped, isDivider });
      }
    }
    return out;
  }, [combinedText, width]);

  const [internalOffset, setInternalOffset] = useState(0);
  const [copied, setCopied] = useState(false);

  const bodyHeight = Math.max(4, height - 6);
  const maxOffset = Math.max(0, lines.length - bodyHeight);
  const offset = Math.min(externalOffset !== undefined ? externalOffset : internalOffset, maxOffset);

  useEffect(() => {
    if (offset > maxOffset) {
      setInternalOffset(maxOffset);
      onScrollChange?.(maxOffset);
    }
  }, [offset, maxOffset, onScrollChange]);

  const updateOffset = (next: number) => {
    const clamped = Math.min(maxOffset, Math.max(0, next));
    setInternalOffset(clamped);
    onScrollChange?.(clamped);
  };

  useInput((input, key) => {
    if (key.escape || input === "q" || input === "Q") {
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
      updateOffset(offset - Math.max(1, bodyHeight - 2));
      return;
    }
    if (key.pageDown) {
      updateOffset(offset + Math.max(1, bodyHeight - 2));
      return;
    }
    if (input === "g") {
      updateOffset(0);
      return;
    }
    if (input === "G") {
      updateOffset(maxOffset);
      return;
    }
    if (input === "c" || input === "C") {
      copyToClipboard(combinedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  });

  const visible = lines.slice(offset, offset + bodyHeight);
  const pct = maxOffset === 0 ? 100 : Math.round((offset / maxOffset) * 100);

  return (
    <Modal
      title="reasoning"
      context={`${thinkSteps.length} segment${thinkSteps.length === 1 ? "" : "s"} · ${lines.length} lines · ${pct}%${copied ? " · copied" : ""}`}
      width={width}
      height={height}
      hints={[
        { keys: "↑↓/jk", label: "scroll" },
        { keys: "pgup/pgdn", label: "page" },
        { keys: "g/G", label: "top/end" },
        { keys: "c", label: "copy" },
        { keys: "esc", label: "close" },
      ]}
    >
      {({ height: h }) => {
        const viewHeight = Math.max(3, h);
        const rows = lines.slice(offset, offset + viewHeight);
        return (
          <Box flexDirection="column" height={viewHeight}>
            {rows.map((row, idx) => (
              <Box key={offset + idx} height={1} overflow="hidden">
                <Text
                  color={row.isDivider ? theme.accent : theme.muted}
                  bold={row.isDivider}
                  wrap="truncate-end"
                >
                  {row.text || " "}
                </Text>
              </Box>
            ))}
          </Box>
        );
      }}
    </Modal>
  );
}
