import React, { useMemo, useState, useEffect } from "react";
import { Box, Text, useInput } from "ink";
import { cellWidth, sliceCells } from "../../display/cells";
import { terminalMermaid } from "../mermaid";
import { useThemeTick } from "../hooks/useThemeTick";
import { theme } from "../theme";
import { Modal } from "./ui/kit";

export function extractDiagrams(responses: string[]): string[] {
  return responses.flatMap(response => [...response.matchAll(/^\s*```mermaid[^\n]*\n([\s\S]*?)^\s*```\s*$/gmi)].map(match => match[1].trim()));
}

export function diagramViewport(lines: string[], x: number, y: number, width: number, height: number): string[] {
  return lines.slice(y, y + height).map(line => sliceCells(line, x, width));
}

export function diagramWheelAction(button: number): { axis: "x" | "y"; delta: number } | null {
  const wheel = button & ~28;
  if (wheel === 64) return { axis: "y", delta: -3 };
  if (wheel === 65) return { axis: "y", delta: 3 };
  if (wheel === 66) return { axis: "x", delta: -3 };
  if (wheel === 67) return { axis: "x", delta: 3 };
  return null;
}

export function DiagramModal({ source, width, height, onClose, externalOffset = 0, onScrollChange, externalX = 0, onScrollXChange, zoom = 1, onZoomChange }: {
  source: string; width: number; height: number; onClose: () => void;
  externalOffset?: number; onScrollChange: (offset: number) => void;
  externalX?: number; onScrollXChange: (offset: number) => void;
  zoom?: number; onZoomChange: (zoom: number) => void;
}) {
  const version = useThemeTick();
  const viewportWidth = Math.max(20, width - 6);
  const viewportHeight = Math.max(4, height - 6);
  const rendered = useMemo(() => terminalMermaid(source, viewportWidth, Number.POSITIVE_INFINITY, zoom), [source, viewportWidth, version, zoom]);
  const [showSource, setShowSource] = useState(false);
  const lines = showSource ? source.split("\n").flatMap(line => {
    const chars = Array.from(line);
    const rows: string[] = [];
    let current = "";
    for (const char of chars) {
      if (cellWidth(current + char) > viewportWidth) { rows.push(current); current = ""; }
      current += char;
    }
    rows.push(current);
    return rows;
  }) : rendered.lines;
  const maxY = Math.max(0, lines.length - viewportHeight);
  const y = Math.min(externalOffset, maxY);
  const contentWidth = Math.max(0, ...lines.map(cellWidth));
  const maxX = Math.max(0, contentWidth - viewportWidth);
  const x = Math.min(externalX, maxX);
  const zoomTo = (next: number) => {
    const factor = next / zoom;
    // Keep the viewport center in place while the chart grows or shrinks.
    onScrollXChange(Math.max(0, Math.round((x + viewportWidth / 2) * factor - viewportWidth / 2)));
    onScrollChange(Math.max(0, Math.round((y + viewportHeight / 2) * factor - viewportHeight / 2)));
    onZoomChange(next);
  };
  useEffect(() => {
    // Match the raw SGR wheel handling used by DiffModal. Keep it local to
    // this viewport so wheel input is not lost behind App-level click guards.
    let pending = "";
    const onData = (chunk: Buffer | string) => {
      pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const pattern = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
      let match: RegExpExecArray | null;
      let consumed = 0;
      const events: number[] = [];
      while ((match = pattern.exec(pending))) {
        events.push(Number(match[1]));
        consumed = pattern.lastIndex;
      }
      // Retain only a possibly split SGR sequence, not unrelated key bytes.
      const trailingEscape = pending.lastIndexOf("\x1b[");
      pending = trailingEscape >= consumed && trailingEscape >= 0 && !/[Mm]/.test(pending.slice(trailingEscape))
        ? pending.slice(trailingEscape)
        : "";
      for (const button of events) {
        const action = diagramWheelAction(button);
        if (!action) continue;
        if (action.axis === "y" && button & 16) {
          zoomTo(Math.max(0.6, Math.min(2, zoom + (action.delta < 0 ? -0.1 : 0.1))));
        } else if (action.axis === "y") {
          onScrollChange(Math.max(0, y + action.delta));
        } else {
          onScrollXChange(Math.max(0, x + action.delta));
        }
      }
    };
    process.stdin.on("data", onData);
    return () => { process.stdin.off("data", onData); };
  }, [zoom, x, y, viewportWidth, viewportHeight, onScrollChange, onScrollXChange, onZoomChange]);
  useEffect(() => { if (externalOffset > maxY) onScrollChange(maxY); }, [externalOffset, maxY, onScrollChange]);
  useEffect(() => { if (externalX > maxX) onScrollXChange(maxX); }, [externalX, maxX, onScrollXChange]);
  useInput((input, key) => {
    if (key.escape || input === "q") { onClose(); return; }
    if (input === "s") { setShowSource(value => !value); onScrollChange(0); onScrollXChange(0); return; }
    if (input === "+" || input === "=") { zoomTo(Math.min(2, zoom + 0.1)); return; }
    if (input === "-") { zoomTo(Math.max(0.6, zoom - 0.1)); return; }
    let next = y;
    if (key.upArrow || input === "k") next--;
    if (key.downArrow || input === "j") next++;
    if (key.pageUp) next -= viewportHeight;
    if (key.pageDown) next += viewportHeight;
    if (key.home) next = 0;
    if (key.end) next = maxY;
    onScrollChange(Math.max(0, Math.min(next, maxY)));
    if (key.leftArrow) onScrollXChange(Math.max(0, x - 4));
    if (key.rightArrow) onScrollXChange(Math.min(maxX, x + 4));
  });
  return <Modal title={showSource ? "diagram source" : "diagram"} context={`row ${y + 1}–${Math.min(y + viewportHeight, lines.length)} of ${lines.length} · ${Math.round(zoom * 100)}%`} width={width} height={height}
    hints={[{ keys: "↑↓ / touchpad", label: "scroll" }, { keys: "←→", label: "pan" }, { keys: "ctrl+wheel / +−", label: "zoom" }, { keys: "pgup/dn", label: "page" }, { keys: "s", label: showSource ? "diagram" : "source" }, { keys: "esc", label: "close" }]}>
    {({ width: w, height: h }) => <Box width={w} height={h} flexDirection="column" overflow="hidden">
      {diagramViewport(lines, x, y, w, h).map((line, i) => <Box key={i} height={1} flexShrink={0} overflow="hidden"><Text color={theme.text} wrap="truncate-end">{line || " "}</Text></Box>)}
    </Box>}
  </Modal>;
}
