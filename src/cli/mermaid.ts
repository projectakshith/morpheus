import { cellWidth, sanitizeOutputLine, sliceCells, truncateCells, wrapCells } from "../display/cells";
import { getGlyphMode } from "./glyphs";
import { theme } from "./theme";

export interface FlowNode { id: string; label: string; decision: boolean; group?: string }
export interface FlowEdge { source: string; target: string; label: string; both?: boolean; directed?: boolean }
export interface Flowchart { nodes: FlowNode[]; edges: FlowEdge[] }

function labelText(text: string): string {
  return text.trim().replace(/^"([\s\S]*)"$/, "$1").replace(/<br\s*\/?\s*>/gi, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function statements(source: string): string[] {
  let quote = false, escaped = false, depth = 0, result = "";
  for (const char of source) {
    if (escaped) { escaped = false; result += char; continue; }
    if (char === "\\") { escaped = true; result += char; continue; }
    if (char === '"') quote = !quote;
    if (!quote && "[({".includes(char)) depth++;
    if (!quote && "])}".includes(char)) depth--;
    result += char === ";" && !quote && depth === 0 ? "\n" : char;
  }
  return result.split("\n").map(line => sanitizeOutputLine(line).trim()).filter(line => line && !line.startsWith("%%"));
}

/** A bounded flowchart subset, parsed locally; unsupported syntax is never silently dropped. */
export function parseFlowchart(source: string): Flowchart {
  const lines = statements(source);
  if (!/^(?:flowchart|graph)\s+(?:TD|TB|BT|LR|RL)\s*$/i.test(lines.shift() ?? "")) throw new Error("Only Mermaid flowcharts are supported");
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  const groups: string[] = [];
  const readNode = (input: string): { id: string; rest: string } => {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(input.trimStart());
    if (!match) throw new Error("Expected node identifier");
    const id = match[1];
    let rest = input.trimStart().slice(id.length).trimStart();
    let label: string | undefined;
    let decision = false;
    if ("[({".includes(rest[0] ?? " ")) {
      const first = rest[0];
      const pairs: Record<string, string> = { "[": "]", "(": ")", "{": "}" };
      const stack: string[] = [];
      let quote = false, escape = false, end = -1;
      for (let i = 0; i < rest.length; i++) {
        const char = rest[i];
        if (escape) { escape = false; continue; }
        if (char === "\\") { escape = true; continue; }
        if (char === '"') { quote = !quote; continue; }
        if (quote) continue;
        if (pairs[char]) stack.push(pairs[char]);
        else if ("])}".includes(char)) {
          if (stack.pop() !== char) throw new Error("Unbalanced node shape");
          if (!stack.length) { end = i; break; }
        }
      }
      if (end < 0) throw new Error("Incomplete node label");
      label = labelText(rest.slice(1, end).replace(/^\[([\s\S]*)\]$/, "$1").replace(/^\(([\s\S]*)\)$/, "$1"));
      decision = first === "{";
      rest = rest.slice(end + 1).trimStart();
    }
    rest = rest.replace(/^:::[\w-]+/, "").trimStart();
    const previous = nodes.get(id);
    nodes.set(id, { id, label: label ?? previous?.label ?? id, decision: label === undefined ? previous?.decision ?? false : decision, group: previous?.group ?? groups[groups.length - 1] });
    return { id, rest };
  };
  for (let line of lines) {
    if (/^(?:classDef|class|style|linkStyle|direction)\s/.test(line)) continue;
    if (/^subgraph\s/.test(line)) { groups.push(labelText(line.replace(/^subgraph\s+/, "").replace(/^\w+\[([\s\S]+)\]$/, "$1"))); continue; }
    if (line === "end") { groups.pop(); continue; }
    const start = readNode(line);
    let from = start.id;
    line = start.rest;
    while (line) {
      const labeled = /^--\s+(.+?)\s+-->\s*/.exec(line);
      const arrow = labeled ? undefined : /^(<-->|<--|-->|-\.->|==>|---)\s*(?:\|([^|]*)\|\s*)?/.exec(line);
      if (!labeled && !arrow) throw new Error(`Unsupported flowchart connection: ${line}`);
      const label = labelText(labeled?.[1] ?? arrow?.[2] ?? "");
      const next = readNode(line.slice((labeled ?? arrow)![0].length));
      const reverse = arrow?.[1] === "<--";
      edges.push({ source: reverse ? next.id : from, target: reverse ? from : next.id, label, both: arrow?.[1] === "<-->", directed: arrow?.[1] !== "---" });
      from = next.id;
      line = next.rest;
    }
  }
  if (!nodes.size) throw new Error("Empty flowchart");
  return { nodes: [...nodes.values()], edges };
}

function color(hex: string, text: string): string {
  const rgb = theme.hexToRgb(hex).join(";");
  const base = theme.hexToRgb(theme.text).join(";");
  return `\x1b[38;2;${rgb}m${text}\x1b[38;2;${base}m`;
}

/** Spatial, layered terminal chart with boxed nodes and orthogonal connectors. */
export function terminalMermaid(source: string, availableWidth: number, previewDepth = Number.POSITIVE_INFINITY, zoom = 1): { lines: string[]; diagram: boolean } {
  const width = Math.max(16, Math.min(Number.isFinite(availableWidth) ? availableWidth : 100, 600));
  const ascii = getGlyphMode() === "ascii";
  try {
    const graph = parseFlowchart(source);
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const edgesBySource = new Map<string, FlowEdge[]>();
    for (const edge of graph.edges) {
      const items = edgesBySource.get(edge.source) ?? [];
      items.push(edge);
      edgesBySource.set(edge.source, items);
    }

    const visited = new Set<string>();
    const treeChildren = new Map<string, Array<{ node: FlowNode; edge: FlowEdge }>>();
    const crossLinks: FlowEdge[] = [];
    const roots = graph.nodes.filter(node => !graph.edges.some(edge => edge.target === node.id && !edge.both));
    const visit = (node: FlowNode, depth: number) => {
      if (depth >= previewDepth) return;
      for (const edge of edgesBySource.get(node.id) ?? []) {
        const target = byId.get(edge.target);
        if (!target) continue;
        if (visited.has(target.id)) { crossLinks.push(edge); continue; }
        visited.add(target.id);
        const children = treeChildren.get(node.id) ?? [];
        children.push({ node: target, edge });
        treeChildren.set(node.id, children);
        visit(target, depth + 1);
      }
    };
    const rootCandidates = Number.isFinite(previewDepth) ? [...roots] : [...roots, ...graph.nodes];
    if (!rootCandidates.length && graph.nodes.length) rootCandidates.push(graph.nodes[0]);
    const layoutRoots: FlowNode[] = [];
    for (const root of rootCandidates) {
      if (visited.has(root.id)) continue;
      layoutRoots.push(root);
      visited.add(root.id);
      visit(root, 0);
    }

    const levels: FlowNode[][] = [];
    const depths = new Map<string, number>();
    const placeLevels = (node: FlowNode, depth: number) => {
      if (depths.has(node.id)) return;
      depths.set(node.id, depth);
      (levels[depth] ??= []).push(node);
      for (const child of treeChildren.get(node.id) ?? []) placeLevels(child.node, depth + 1);
    };
    for (const root of layoutRoots) placeLevels(root, 0);

    const leafMemo = new Map<string, number>();
    const leafCount = (node: FlowNode): number => {
      if (leafMemo.has(node.id)) return leafMemo.get(node.id)!;
      const children = treeChildren.get(node.id) ?? [];
      const count = children.length ? children.reduce((sum, child) => sum + leafCount(child.node), 0) : 1;
      leafMemo.set(node.id, count);
      return count;
    };
    const totalLeaves = Math.max(1, layoutRoots.reduce((sum, root) => sum + leafCount(root), 0));
    const baseGap = 2;
    const baseCardWidth = Math.max(6, Math.min(46, Math.floor((width - baseGap * (totalLeaves - 1)) / totalLeaves)));
    const gap = Math.max(1, Math.round(baseGap * zoom));
    // Zoom changes chart spacing only; keep card geometry and label wrapping stable.
    const cardWidth = baseCardWidth;
    const naturalWidth = totalLeaves * (cardWidth + gap) - gap;
    const canvasWidth = Math.max(width, naturalWidth);
    const treeWidth = naturalWidth;
    const leftPad = Math.max(0, Math.floor((canvasWidth - treeWidth) / 2));
    const slot = cardWidth + gap;
    const centers = new Map<string, number>();
    let leafCursor = 0;
    const assignCenters = (node: FlowNode): number => {
      const children = treeChildren.get(node.id) ?? [];
      let center: number;
      if (!children.length) {
        center = leftPad + leafCursor * slot + cardWidth / 2;
        leafCursor++;
      } else {
        const childCenters = children.map(child => assignCenters(child.node));
        center = childCenters.reduce((sum, value) => sum + value, 0) / childCenters.length;
      }
      centers.set(node.id, Math.round(center));
      return center;
    };
    for (const root of layoutRoots) assignCenters(root);

    const nodeLines = new Map<string, string[]>();
    for (const node of graph.nodes) {
      if (!visited.has(node.id)) continue;
      const boxWidth = cardWidth;
      const inner = Math.max(1, boxWidth - 4);
      const label = `[${node.id}] ${node.decision ? (ascii ? "? " : "◇ ") : ""}${node.label}`;
      const content = wrapCells(label, inner);
      const top = ascii ? `+${"-".repeat(boxWidth - 2)}+` : `┌${"─".repeat(boxWidth - 2)}┐`;
      const bottom = ascii ? `+${"-".repeat(boxWidth - 2)}+` : `└${"─".repeat(boxWidth - 2)}┘`;
      const side = ascii ? "|" : "│";
      const rows = [color(theme.accent, top)];
      for (const text of content) {
        const padded = text + " ".repeat(Math.max(0, inner - cellWidth(text)));
        rows.push(color(theme.accent, side + " ") + color(node.decision ? theme.subheading : theme.text, padded) + color(theme.accent, " " + side));
      }
      rows.push(color(theme.accent, bottom));
      nodeLines.set(node.id, rows);
    }

    const output: string[] = [];
    const compose = (items: FlowNode[], rowIndex: number): string => {
      let line = "";
      let cursor = 0;
      for (const node of [...items].sort((a, b) => centers.get(a.id)! - centers.get(b.id)!)) {
        const x = centers.get(node.id)! - Math.floor(cardWidth / 2);
        if (x > cursor) line += " ".repeat(x - cursor);
        const part = nodeLines.get(node.id)?.[rowIndex] ?? " ".repeat(cardWidth);
        line += part;
        cursor = x + cardWidth;
      }
      return line;
    };
    const put = (cells: string[], x: number, text: string) => {
      let col = x;
      for (const char of Array.from(text)) {
        const w = cellWidth(char);
        if (col >= 0 && col < cells.length) cells[col] = char;
        if (w === 2 && col + 1 < cells.length) cells[col + 1] = " ";
        col += w;
      }
    };
    const lineChar = ascii ? "-" : "─";
    const vert = ascii ? "|" : "│";
    const branch = ascii ? "+" : "┬";
    const join = ascii ? "+" : "┴";
    const down = ascii ? "v" : "▼";

    for (let depth = 0; depth < levels.length; depth++) {
      const layer = levels[depth] ?? [];
      const height = Math.max(0, ...layer.map(node => nodeLines.get(node.id)?.length ?? 0));
      for (let rowIndex = 0; rowIndex < height; rowIndex++) output.push(compose(layer, rowIndex));
      if (depth === levels.length - 1) break;

      // Separate the branch label, bus, and arrow into distinct rows. Keeping
      // these apart prevents labels from erasing the connector line beneath them.
      const connectorHeight = Math.max(3, Math.round(4 * zoom));
      const connectors = Array.from({ length: connectorHeight }, () => Array(canvasWidth).fill(" ") as string[]);
      const parents = layer.filter(node => (treeChildren.get(node.id)?.length ?? 0) > 0);
      for (const parent of parents) {
        const children = treeChildren.get(parent.id) ?? [];
        const parentX = centers.get(parent.id)!;
        put(connectors[0], parentX, vert);
        const childXs = children.map(child => centers.get(child.node.id)!);
        const left = Math.min(...childXs), right = Math.max(...childXs);
        if (children.length === 1) {
          put(connectors[1], parentX, vert);
        } else {
          for (let x = left; x <= right; x++) put(connectors[1], x, lineChar);
          put(connectors[1], parentX, join);
          for (const x of childXs) put(connectors[1], x, branch);
        }
        for (const child of children) {
          const x = centers.get(child.node.id)!;
          const label = child.edge.label;
          if (label) {
            const siblings = childXs.filter(other => other !== x).map(other => Math.abs(other - x));
            const labelWidth = Math.max(1, Math.min(cardWidth - 2, siblings.length ? Math.min(...siblings) - 2 : cardWidth - 2));
            const caption = truncateCells(label, labelWidth);
            if (connectorHeight === 3) {
              const branchCaption = `${caption} ${down}`;
              put(connectors[2], x - Math.floor(cellWidth(branchCaption) / 2), branchCaption);
            } else {
              put(connectors[2], x - Math.floor(cellWidth(caption) / 2), caption);
              put(connectors[connectorHeight - 1], x, down);
            }
          } else {
            put(connectors[connectorHeight - 1], x, down);
          }
        }
      }
      for (let rowIndex = 0; rowIndex < connectors.length; rowIndex++) {
        const raw = connectors[rowIndex].join("").replace(/\s+$/, "");
        output.push(color(rowIndex === connectors.length - 1 ? theme.accentBright : theme.subheading, raw));
      }
    }

    if (crossLinks.length) {
      output.push("");
      output.push(color(theme.subheading, ascii ? "return links" : "↶ return links"));
      for (const edge of crossLinks) {
        const label = `${edge.source}${edge.label ? ` · ${edge.label}` : ""} ${arrowForFlowEdge(edge, ascii)} ${edge.target}`;
        output.push(color(theme.muted, wrapCells(label, width)[0] ?? label));
      }
    }
    return { lines: output.map(line => cellWidth(line) > width ? truncateCells(line, width) : line), diagram: true };
  } catch {
    return { lines: ["Source view · unsupported or incomplete flowchart", ...source.split("\n").flatMap(line => wrapCells(sanitizeOutputLine(line), width))], diagram: false };
  }
}

function arrowForFlowEdge(edge: FlowEdge, ascii: boolean): string {
  return edge.both ? (ascii ? "<->" : "↔") : edge.directed === false ? (ascii ? "--" : "─") : (ascii ? "->" : "→");
}

export function previewMermaid(source: string, width: number): { lines: string[]; diagram: boolean } {
  const result = terminalMermaid(source, width, 1);
  const graph = (() => { try { return parseFlowchart(source); } catch { return undefined; } })();
  const summary = graph ? `${graph.nodes.length} nodes · ${graph.edges.length} connections` : "Mermaid source";
  const safeWidth = Math.max(1, width);
  const lines = result.lines.slice(0, 9).map(line => sliceCells(line, 0, safeWidth));
  return { lines: [...lines, color(theme.muted, wrapCells(`${summary} · click to expand`, safeWidth)[0])], diagram: true };
}
