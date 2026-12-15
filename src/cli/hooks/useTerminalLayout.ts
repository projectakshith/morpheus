import { useWindowSize } from "ink";

export interface TerminalLayout {
  frameWidth: number;
  frameHeight: number;
  paddingX: number;
  paddingTop: number;
  paddingBottom: number;
  terminalWidth: number;
  terminalHeight: number;
  contentWidth: number;
  contentOffsetX: number;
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

export function useTerminalLayout(_isThinking: boolean = false): TerminalLayout {
  const { columns, rows } = useWindowSize();

  const frameWidth = columns || process.stdout.columns || 80;
  const rawRows = rows || process.stdout.rows || 24;
  // Ink 7 unconditionally clears the entire terminal on win32 when outputHeight >= rows.
  const frameHeight = process.platform === "win32" ? Math.max(12, rawRows - 1) : rawRows;
  const paddingX = frameWidth >= 60 ? 2 : frameWidth >= 40 ? 1 : 0;
  // No top/bottom padding rows: fully-empty lines are trimmed by Ink
  // instead of painted, so on transparent terminals they show the
  // terminal's own background/blur through as bands above/below the UI.
  // Side padding is fine — those cells share lines with painted content.
  const paddingTop = 0;
  const paddingBottom = 0;
  const terminalWidth = frameWidth - paddingX * 2;
  const terminalHeight = frameHeight - paddingTop - paddingBottom;

  // Single full-width canvas (no right panel); tool gists float as right-aligned margin notes
  const isSplitLayout = false;
  const railWidth = 0;
  const contentWidth = terminalWidth;
  const contentOffsetX = 0;

  const leftWidth = terminalWidth;
  const rightWidth = 0;

  const headerHeight = 1;
  const statusBarHeight = 0;
  const inputBoxHeight = 3;
  const usageFooterHeight = 1;
  const workspaceHeight = Math.max(4, terminalHeight - headerHeight - statusBarHeight - inputBoxHeight - usageFooterHeight);
  const feedHeight = workspaceHeight;
  const maxLineWidth = Math.min(88, Math.max(20, leftWidth - 4));

  return {
    frameWidth,
    frameHeight,
    paddingX,
    paddingTop,
    paddingBottom,
    terminalWidth,
    terminalHeight,
    contentWidth,
    contentOffsetX,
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
