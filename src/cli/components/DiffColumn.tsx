import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import type { RightLine, DiffColumnProps, FileEditRecord, ToolStepRecord } from "../types";
import { renderLineWithSelection } from "../utils/text";

export type { RightLine, DiffColumnProps, FileEditRecord, ToolStepRecord };

export const RIGHT_FOOTER_HEIGHT = 2;

export function DiffColumn({ width, height, lines, statusInfo, selection }: DiffColumnProps) {
  const hasFooter = Boolean(statusInfo);
  const contentHeight = Math.max(1, height - (hasFooter ? RIGHT_FOOTER_HEIGHT : 0));

  const visible = lines.slice(0, contentHeight);
  const padCount = Math.max(0, contentHeight - visible.length);
  const innerWidth = Math.max(16, width - 1);

  const elapsed = statusInfo?.elapsedSeconds ?? 0;
  const timeStr = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  const isRunning = statusInfo?.status === "running";
  const isAborted = statusInfo?.status === "aborted";
  const isError = statusInfo?.status === "error";

  const dot = isRunning ? "●" : "○";
  const stateWord = isRunning ? "running" : isAborted ? "stopped" : isError ? "failed" : "idle";
  const stateColor = isRunning ? theme.accentBright : isAborted ? theme.warning : isError ? theme.diffRemove : theme.muted;
  const queue = (statusInfo?.queueCount ?? 0) > 0 ? ` · ${statusInfo!.queueCount} queued` : "";
  const left = ` ${dot} ${stateWord} · step ${statusInfo?.stepCount ?? 0}/${statusInfo?.maxSteps ?? 25} · ${timeStr}${queue}`;

  return (
    <Box
      flexDirection="column"
      width={width}
      height={height}
      overflow="hidden"
      borderStyle="single"
      borderBackgroundColor={theme.bg}
      borderLeft={true}
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderColor={theme.border}
      paddingLeft={0}
    >
      {visible.map((line, idx) => (
        <Box key={line.id} height={1} overflow="hidden">
          <Text> </Text>
          {renderLineWithSelection(line.node, idx, "right", selection)}
          <Text> </Text>
        </Box>
      ))}
      {Array.from({ length: padCount }).map((_, idx) => (
        <Box key={`pad_${idx}`} height={1} overflow="hidden">
          <Text>
            {" ".repeat(innerWidth)}
          </Text>
        </Box>
      ))}

      {hasFooter && (
        <Box flexDirection="column" height={RIGHT_FOOTER_HEIGHT} overflow="hidden">
          <Box height={1} overflow="hidden">
            <Text color={theme.border}>
              {"─".repeat(innerWidth)}
            </Text>
          </Box>
          <Box height={1} overflow="hidden" justifyContent="center">
            <Text wrap="truncate-end">
              <Text color={stateColor}>{` ${dot} ${stateWord}`}</Text>
              <Text color={theme.muted}>{left.slice(` ${dot} ${stateWord}`.length)}</Text>
            </Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}
