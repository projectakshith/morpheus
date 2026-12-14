import React from "react";
import { Box, Text } from "ink";
import { theme } from "../theme";
import { glyphs, MORPHEUS_MARK } from "../glyphs";

export interface HeaderProps {
  version: string;
  model: string;
  branch?: string;
  gitStatus?: string;
  mode?: "coding" | "security";
  target?: string;
  cwd?: string;
  width?: number;
  autopilot?: boolean;
  closedLidReady?: boolean;
  viewMode?: "chat" | "inspector";
  toolCount?: number;
  toast?: string | null;
}

export function Header({
  version,
  model,
  branch,
  gitStatus,
  mode = "coding",
  target,
  width: customWidth,
  autopilot = false,
  closedLidReady = false,
  viewMode = "chat",
  toolCount = 0,
  toast = null,
}: HeaderProps) {
  const width = customWidth ?? Math.max(40, process.stdout.columns ? process.stdout.columns - 2 : 76);

  const contextLabel = mode === "security" ? target : branch;
  const contextStatus = mode === "security" ? undefined : gitStatus;
  const inspectHint = viewMode === "inspector"
    ? "← chat"
    : toolCount > 0
    ? `→ ${toolCount} tools`
    : "→ inspect";
  const rightBadgeText = toast ? `${glyphs.success} ${toast}` : inspectHint;

  return (
    <Box flexDirection="row" width={width} height={1} overflow="hidden" justifyContent="space-between">
      <Box flexShrink={1} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={theme.accentBright} bold>{MORPHEUS_MARK} morpheus</Text>
          <Text color={theme.muted}> v{version}</Text>
          {autopilot ? (
            <Text color={theme.accentBright} bold>
              {` ${glyphs.spark} autopilot`}
              {closedLidReady ? <Text color={theme.success}> {glyphs.success}</Text> : null}
            </Text>
          ) : null}
          {mode !== "security" && contextLabel ? (
            <Text>
              <Text color={theme.borderSubtle}>  ·  </Text>
              <Text color={theme.muted}>{glyphs.gitBranch} {contextLabel}</Text>
              {contextStatus && contextStatus !== "clean" ? (
                <Text color={theme.accentBright}>{` [${contextStatus}]`}</Text>
              ) : null}
            </Text>
          ) : null}
          {toast ? <Text color={theme.accentBright} bold>{`  ${rightBadgeText}`}</Text> : null}
        </Text>
      </Box>

      {mode === "security" ? (
        <Box flexShrink={1} marginX={2} overflow="hidden">
          <Text color={theme.accent} bold wrap="truncate-end">
            {`${glyphs.warning} attack${target ? ` · ${target}` : ""}`}
          </Text>
        </Box>
      ) : null}

      <Box flexShrink={0} marginLeft={2}>
        <Text wrap="truncate-start">
          <Text color={theme.muted}>{model}</Text>
          {viewMode === "inspector" ? (
            <>
              <Text color={theme.borderSubtle}>  ·  </Text>
              <Text color={theme.accentBright}>{inspectHint}</Text>
            </>
          ) : null}
        </Text>
      </Box>
    </Box>
  );
}
