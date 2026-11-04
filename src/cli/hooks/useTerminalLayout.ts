import { useWindowSize } from "ink";

export interface TerminalLayout {
  frameWidth: number;
  frameHeight: number;
  paddingX: number;
  paddingTop: number;
  paddingBottom: number;
  terminalWidth: number;
  terminalHeight: number;
  isSplitLayout: boolean;
  leftWidth: number;
  rightWidth: number;
  headerHeight: number;
  statusBarHeight: number;
  inputBoxHeight: number;
  usageFooterHeight: number;
  workspaceHeight: number;
  feedHeight: number;
  maxLineWidth: number;
}

export function useTerminalLayout(isThinking: boolean = false): TerminalLayout {
  const { columns, rows } = useWindowSize();

  const frameWidth = columns || process.stdout.columns || 80;
  const frameHeight = rows || process.stdout.rows || 24;
  const paddingX = frameWidth >= 40 ? 1 : 0;
  const paddingTop = frameHeight >= 16 ? 1 : 0;
  const paddingBottom = paddingTop;
  const terminalWidth = frameWidth - paddingX * 2;
  const terminalHeight = frameHeight - paddingTop - paddingBottom;
  const isSplitLayout = terminalWidth >= 72;
  const leftWidth = isSplitLayout ? Math.floor(terminalWidth * 0.58) : terminalWidth;
  const rightWidth = isSplitLayout ? terminalWidth - leftWidth : 0;

  const headerHeight = 2;
  const statusBarHeight = isSplitLayout ? 0 : 2;
  const inputBoxHeight = 3;
  const usageFooterHeight = terminalWidth >= 140 ? 1 : 2;
  const workspaceHeight = Math.max(4, terminalHeight - headerHeight - statusBarHeight - inputBoxHeight - usageFooterHeight);
  const feedHeight = workspaceHeight;
  const maxLineWidth = Math.max(20, leftWidth - 6);

  return {
    frameWidth,
    frameHeight,
    paddingX,
    paddingTop,
    paddingBottom,
    terminalWidth,
    terminalHeight,
    isSplitLayout,
    leftWidth,
    rightWidth,
    headerHeight,
    statusBarHeight,
    inputBoxHeight,
    usageFooterHeight,
    workspaceHeight,
    feedHeight,
    maxLineWidth,
  };
}
