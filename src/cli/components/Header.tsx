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
}: HeaderProps) {
  const width = customWidth ?? Math.max(40, process.stdout.columns ? process.stdout.columns - 2 : 76);

  const autopilotTag = autopilot ? ` ${glyphs.spark} autopilot${closedLidReady ? ` ${glyphs.success}` : ""}` : "";
  const brand = `${MORPHEUS_MARK} morpheus v${version}${autopilotTag}`;
  const contextLabel = mode === "security" ? target : branch;
  const contextStatus = mode === "security" ? undefined : gitStatus;
  const gitInfo = contextLabel ? ` │ ${mode === "security" ? glyphs.key : glyphs.gitBranch} ${contextLabel}${contextStatus ? ` [${contextStatus}]` : ""}` : "";
  const modelTag = `[ ${model} ]`;

  const leftLen = brand.length + gitInfo.length;
  const rightLen = modelTag.length;
  const padBetween = Math.max(1, width - leftLen - rightLen - 1);

  return (
    <Box flexDirection="column" width={width} height={2} overflow="hidden">
      <Box height={1} overflow="hidden" width={width}>
        {mode === "security" ? (
          <Box flexDirection="row" width={width}>
            <Box flexShrink={0}>
              <Text wrap="truncate-end">
                <Text color={theme.accentBright} bold>{MORPHEUS_MARK} morpheus</Text>
                <Text color={theme.muted}> v{version}</Text>
                {autopilot ? <Text color={theme.accentBright} bold>{` ${glyphs.spark} autopilot`}{closedLidReady ? <Text color={theme.success}> {glyphs.success}</Text> : null}</Text> : null}
              </Text>
            </Box>
            <Box flexGrow={1} alignItems="center" justifyContent="center" overflow="hidden">
              <Text color={theme.accent} bold wrap="truncate-end">
                {`${glyphs.warning} attack${target ? `  │  ${glyphs.key} ${target}` : ""}`}
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text wrap="truncate-start">
                <Text color={theme.border}>[ </Text>
                <Text color={theme.secondary}>{model}</Text>
                <Text color={theme.border}> ]</Text>
              </Text>
            </Box>
          </Box>
        ) : <Text wrap="truncate-end">
          <Text color={theme.accentBright} bold>
            {MORPHEUS_MARK} morpheus
          </Text>
          <Text color={theme.muted}> v{version}</Text>
          {autopilot ? <Text color={theme.accentBright} bold>{` ${glyphs.spark} autopilot`}{closedLidReady ? <Text color={theme.success}> {glyphs.success}</Text> : null}</Text> : null}
          {contextLabel ? (
            <Text>
              <Text color={theme.border}> │ </Text>
              <Text color={theme.secondary}>{glyphs.gitBranch} {contextLabel}</Text>
              {contextStatus ? (
                <Text color={contextStatus !== "clean" ? theme.accentBright : theme.muted}>
                  {` [${contextStatus}]`}
                </Text>
              ) : null}
            </Text>
          ) : null}
          {" ".repeat(padBetween)}
          <Text color={theme.border}>[ </Text>
          <Text color={theme.secondary}>{model}</Text>
          <Text color={theme.border}> ]</Text>
        </Text>}
      </Box>
      <Box height={1} overflow="hidden">
        <Text color={theme.border}>
          {"─".repeat(width)}
        </Text>
      </Box>
    </Box>
  );
}
