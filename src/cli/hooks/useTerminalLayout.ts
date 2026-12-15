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
  // Full-bleed frame: no inset padding. Ink does not reliably paint
  // background into padding/blank cells, so on transparent terminals
  // (e.g. Ghostty with blur) inset padding shows the desktop through.
  // The root box paints theme.bg over the whole frame instead.
  const paddingX = 0;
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
