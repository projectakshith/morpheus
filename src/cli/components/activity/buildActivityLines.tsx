import React from "react";
import { Text } from "ink";
import type { Thread, ThreadStep, FileEditRecord, RightLine } from "../../types";
import { theme } from "../../theme";
import { getGlyphMode, glyphs } from "../../glyphs";
import { highlightCode } from "../../highlight";
import { cellWidth, truncateCells, truncateCellsStart, wrapCells } from "../../../display/cells";
import { describeStep, relativePath, type CardModel, type QuietItem, type SeraphBody, type SeraphHit, shortSymbol } from "../../../display/describeStep";

const BODY_LIMITS = { diff: 10, code: 6, text: 6, seraph: 24 } as const;
const STRIP_MAX_LINES = 2;
const VERB_WIDTH = 6;

export interface ActivityOptions {
  threads: Thread[];
  edits: FileEditRecord[];
  width: number;
  toggledIds?: Set<string>;
  openedTurnIds?: Set<string>;
  expandLatestTools?: boolean;
  detailed?: boolean;
  cwd?: string;
  now?: number;
}

interface Seg {
  text: string;
  color?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
}

interface RowMeta {
  toolId?: string;
  toolModalId?: string;
  threadId?: string;
  editFilePath?: string;
}

export function getToolGlyph(verb: string, stepNameOrTarget?: string): string {
  const name = ((verb || "") + " " + (stepNameOrTarget || "")).toLowerCase();
  if (name.includes("delegate_tasks") || name.includes("delegate")) return glyphs.brain || "◎";
  if (name.includes("yab") || name.includes("browser") || name.includes("chrome") || name.includes("tab") || name.includes("http") || name.includes("network")) {
    return glyphs.network || "󰖟";
  }
  if (name.includes("mcp") || name.startsWith("mcp_")) {
    return glyphs.server || "󰒋";
  }
  if (name.includes("seraph")) {
    return glyphs.spark || "⚡";
  }
  if (name.includes("security") || name.includes("auth") || name.includes("vuln") || name.includes("token")) {
    return glyphs.key || "󰌆";
  }
  if (name.includes("skill") || name.includes("guide") || name.includes("rule")) {
    return glyphs.skill || "✦";
  }
  if (verb === "read" || name.includes("read") || name.includes("cat")) {
    return glyphs.file || "󰈚";
  }
  if (verb === "edit" || verb === "write" || name.includes("edit") || name.includes("write")) {
    return glyphs.fileEdit || "󰏫";
  }
  if (verb === "run" || verb === "bash" || name.includes("command") || name.includes("bash") || name.includes("exec")) {
    return glyphs.bash || "";
  }
  if (verb === "search" || verb === "grep" || name.includes("grep") || name.includes("search") || name.includes("find")) {
    return glyphs.search || "󰍉";
  }
  if (verb === "list" || name.includes("list") || name.includes("dir")) {
    return glyphs.folder || "󰉋";
  }
  return glyphs.info || "?";
}

function row(id: string, segs: Seg[], width: number, meta: RowMeta = {}, fillBg?: string): RightLine {
  const fitted: Seg[] = [];
  let used = 0;
  for (const seg of segs) {
    const room = width - used;
    if (room <= 0) break;
    const w = cellWidth(seg.text);
    if (w <= room) {
      fitted.push(seg);
      used += w;
    } else {
      fitted.push({ ...seg, text: truncateCells(seg.text, room) });
      used += cellWidth(truncateCells(seg.text, room));
      break;
    }
  }
  const pad = Math.max(0, width - used);
  return {
    id,
    ...meta,
    node: (
      <Text backgroundColor={fillBg ?? undefined} wrap="truncate-end">
        {fitted.map((seg, i) => (
          <Text
            key={i}
            color={seg.color}
            backgroundColor={seg.bg ?? fillBg ?? undefined}
            bold={seg.bold}
            italic={seg.italic}
            dimColor={seg.dim}
          >
            {seg.text}
          </Text>
        ))}
        {pad > 0 ? <Text backgroundColor={fillBg ?? undefined}>{" ".repeat(pad)}</Text> : null}
      </Text>
    ),
  };
}

function blank(id: string, width: number): RightLine {
  return row(id, [], width);
}

function verbColor(verb: string, failed: boolean): string {
  if (failed) return theme.error;
  switch (verb) {
    case "edit":
      return theme.accentBright;
    case "write":
      return theme.diffAdd;
    case "run":
      return theme.warning;
    case "fetch":
      return theme.diffHunk;
    default:
      return theme.secondary;
  }
}

function statusSegs(card: CardModel): Seg[] {
  if (card.running) return [{ text: card.status, color: theme.accent, italic: true }];
  if (card.verb === "edit" && !card.failed && card.added !== undefined) {
    return [
      { text: `+${card.added}`, color: theme.diffAdd, bold: true },
      { text: " " },
      { text: `−${card.removed ?? 0}`, color: theme.diffRemove, bold: true },
    ];
  }
  if (!card.status) return [];
  return [{ text: card.status, color: card.failed ? theme.error : theme.muted }];
}

function segsWidth(segs: Seg[]): number {
  return segs.reduce((w, s) => w + cellWidth(s.text), 0);
}

function fitTarget(card: CardModel, room: number): string {
  if (room <= 0) return "";
  return card.targetIsPath ? truncateCellsStart(card.target, room) : truncateCells(card.target, room);
}

interface BodyRow {
  segs: Seg[];
  bg?: string;
}

function diffBody(card: CardModel, inner: number): BodyRow[] {
  if (card.body.type !== "diff") return [];
  const { rows, lang } = card.body;
  const gutter = Math.max(...rows.map((r) => String(r.lineNo ?? "").length), 1);
  return rows.map((r) => {
    if (r.kind === "gap") {
      return { segs: [{ text: `${" ".repeat(gutter)}   ⋯`, color: theme.muted }] };
    }
    const num = String(r.lineNo ?? "").padStart(gutter);
    const marker = r.kind === "add" ? "+" : r.kind === "del" ? "−" : " ";
    const markerColor = r.kind === "add" ? theme.diffAdd : r.kind === "del" ? theme.diffRemove : theme.muted;
    const bg = r.kind === "add" ? theme.bgDiffAdd : r.kind === "del" ? theme.bgDiffRemove : undefined;
    const codeRoom = Math.max(0, inner - gutter - 3);
    const code =
      r.kind === "del"
        ? { text: truncateCells(r.text, codeRoom), color: theme.diffRemove }
        : { text: truncateCells(highlightCode(r.text, lang), codeRoom) };
    return {
      bg,
      segs: [
        { text: num, color: theme.muted, bg },
        { text: ` ${marker} `, color: markerColor, bold: r.kind !== "ctx", bg },
        { ...code, bg },
      ],
    };
  });
}

function codeBody(card: CardModel, inner: number): BodyRow[] {
  if (card.body.type !== "code") return [];
  const { lines, lang } = card.body;
  const gutter = String(lines.length).length;
  return lines.map((line, i) => ({
    segs: [
      { text: String(i + 1).padStart(gutter), color: theme.muted },
      { text: "  " },
      { text: truncateCells(highlightCode(line, lang), Math.max(0, inner - gutter - 2)) },
    ],
  }));
}

const SCAN_TRAIL = "░▒▓█▓▒░";
const VIEW_LABELS: Record<string, string> = {
  lexical: "α lex",
  semantic: "β sem",
  structural: "γ struct",
  graph: "δ graph",
  evolution: "ε evo",
};

function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

function commitColor(commit: string, commits: string[]): string {
  const palette = [theme.diffHunk, theme.warning, theme.accentBright, theme.diffRemove];
  return palette[Math.max(0, commits.indexOf(commit)) % palette.length];
}

function meter(fraction: number, cells: number, fill = "█", empty = "░"): Seg[] {
  const filled = Math.max(0, Math.min(cells, Math.round(fraction * cells)));
  return [
    { text: fill.repeat(filled), color: theme.accentBright },
    { text: empty.repeat(cells - filled), color: theme.border },
  ];
}

function seraphScan(inner: number, now: number): BodyRow[] {
  const label = "◌ seraph scanning index ";
  const lane = Math.max(8, inner - label.length);
  const pos = Math.floor(now / 70) % (lane + SCAN_TRAIL.length);
  const cells = Array.from({ length: lane }, (_, i) => {
    const offset = i - (pos - SCAN_TRAIL.length);
    return offset >= 0 && offset < SCAN_TRAIL.length ? SCAN_TRAIL[offset] : "·";
  }).join("");
  return [
    {
      segs: [
        { text: label, color: theme.accent, italic: true },
        { text: cells, color: theme.accentBright },
      ],
    },
  ];
}

function seraphIndexRows(card: CardModel, inner: number): BodyRow[] {
  if (card.body.type !== "seraph" || !card.body.index) return [];
  const { commit, parsedFiles, reusedChunks, totalChunks, ms } = card.body.index;
  const rows: BodyRow[] = [];
  const time = ms === undefined ? "" : ms < 1000 ? ` · ${Math.round(ms)}ms` : ` · ${(ms / 1000).toFixed(1)}s`;
  rows.push({
    segs: [
      { text: "⬡ ", color: theme.accent },
      { text: shortCommit(commit), color: theme.warning, bold: true },
      { text: ` · ${totalChunks} chunks · parsed ${parsedFiles} file${parsedFiles === 1 ? "" : "s"}${time}`, color: theme.muted },
    ],
  });
  if (totalChunks > 0) {
    const ratio = reusedChunks / totalChunks;
    const label = "  reuse ";
    const pct = ` ${Math.round(ratio * 100)}%`;
    const cells = Math.max(6, Math.min(28, inner - label.length - pct.length));
    rows.push({ segs: [{ text: label, color: theme.muted }, ...meter(ratio, cells, "▰", "▱"), { text: pct, color: theme.accentBright, bold: true }] });
  }
  return rows;
}

function seraphHitRows(hit: SeraphHit, rank: number, inner: number, commits: string[], showCommit: boolean, expanded: boolean, ranked = true): BodyRow[] {
  const glyph = rank === 1 ? "◈" : "◇";
  const name = hit.symbol || hit.path.split("/").pop() || hit.path;
  const scoreText = ` ${hit.relevance.toFixed(2)}`;
  const barCells = !ranked ? 0 : inner >= 48 ? 10 : inner >= 36 ? 6 : 0;
  const rankText = `${glyph} ${rank} `;
  const right = barCells ? barCells + scoreText.length : 0;
  const nameRoom = Math.max(4, inner - cellWidth(rankText) - right - 1);
  const shownName = truncateCells(name, nameRoom);
  const gap = Math.max(1, inner - cellWidth(rankText) - cellWidth(shownName) - right);
  const rows: BodyRow[] = [
    {
      segs: [
        { text: rankText, color: rank === 1 ? theme.accentBright : theme.accent, bold: rank === 1 },
        { text: shownName, color: theme.text, bold: true },
        { text: " ".repeat(gap) },
        ...(barCells ? meter(hit.relevance, barCells) : []),
        ...(barCells ? [{ text: scoreText, color: rank === 1 ? theme.accentBright : theme.muted }] : []),
      ],
    },
  ];
  const location = `${hit.path}:${hit.startLine}-${hit.endLine}`;
  const tag = showCommit && hit.commit ? ` @${shortCommit(hit.commit)}` : "";
  const others = hit.versions.length - 1;
  const spread = others > 0 ? ` +${others} version${others === 1 ? "" : "s"} same code` : "";
  rows.push({
    segs: [
      { text: "    " },
      { text: truncateCellsStart(location, Math.max(4, inner - 4 - tag.length - spread.length)), color: theme.diffHunk },
      ...(tag ? [{ text: tag, color: commitColor(hit.commit, commits), bold: true }] : []),
      ...(spread ? [{ text: spread, color: theme.muted, italic: true }] : []),
    ],
  });
  if (expanded) {
    const gutter = String(hit.startLine + hit.preview.length).length;
    hit.preview.forEach((line, i) => {
      rows.push({
        bg: theme.bg,
        segs: [
          { text: "    " },
          { text: String(hit.startLine + i).padStart(gutter), color: theme.muted, bg: theme.bg },
          { text: " ┃ ", color: theme.border, bg: theme.bg },
          { text: truncateCells(highlightCode(line, hit.lang), Math.max(0, inner - 7 - gutter)), bg: theme.bg },
        ],
      });
    });
    const views = Object.entries(hit.views).filter(([, v]) => v > 0);
    if (views.length > 1) {
      const segs: Seg[] = [{ text: "    " }];
      for (const [view, value] of views) {
        segs.push({ text: `${VIEW_LABELS[view] ?? view} `, color: theme.muted }, ...meter(value, 4, "▮", "▯"), { text: "  " });
      }
      rows.push({ segs });
    }
  }
  return rows;
}

const CHANGE_GLYPH: Record<string, string> = { added: "+", modified: "~", renamed: "↷", moved: "⇢", deleted: "−" };

function changeColor(change: string): string {
  if (change === "added") return theme.diffAdd;
  if (change === "deleted") return theme.diffRemove;
  if (change === "renamed" || change === "moved") return theme.warning;
  return theme.diffHunk;
}

function seraphDepsRows(body: SeraphBody, inner: number): BodyRow[] {
  const deps = body.deps;
  if (!deps) return [];
  const rows: BodyRow[] = [
    {
      segs: [
        { text: "◈ ", color: theme.accentBright },
        { text: truncateCells(shortSymbol(deps.root), Math.max(4, inner - 20)), color: theme.text, bold: true },
        { text: `  ${deps.direction === "in" ? "callers" : deps.direction === "both" ? "both ways" : "calls out"}`, color: theme.muted },
      ],
    },
  ];
  if (deps.chains.length === 0) {
    rows.push({ segs: [{ text: "  ◌ no dependencies found", color: theme.muted, italic: true }] });
    return rows;
  }
  for (const chain of deps.chains) {
    const segs: Seg[] = [{ text: "  " }];
    chain.steps.forEach((step, i) => {
      segs.push({ text: i === 0 ? "└ " : " → ", color: theme.border });
      segs.push({ text: `${step.kind} `, color: theme.muted });
      segs.push({ text: shortSymbol(step.symbol), color: i === chain.steps.length - 1 ? theme.diffHunk : theme.secondary });
    });
    const last = chain.steps[chain.steps.length - 1]?.symbol ?? "";
    const file = last.includes("::") ? last.slice(0, last.lastIndexOf("::")) : last;
    const used = segsWidth(segs);
    if (file && used + file.length + 2 < inner) segs.push({ text: `  ${file}`, color: theme.border });
    rows.push({ segs });
  }
  return rows;
}

function seraphCompareRows(body: SeraphBody, inner: number): BodyRow[] {
  const cmp = body.compare;
  if (!cmp) return [];
  const rows: BodyRow[] = [];
  const head: Seg[] = [
    { text: "⬡ ", color: theme.accent },
    { text: shortCommit(cmp.from), color: theme.warning, bold: true },
    { text: " → ", color: theme.muted },
    { text: shortCommit(cmp.to), color: theme.diffHunk, bold: true },
    { text: "   " },
  ];
  for (const kind of ["added", "modified", "renamed", "moved", "deleted"]) {
    const n = cmp.summary[kind] ?? 0;
    if (n > 0) head.push({ text: `${CHANGE_GLYPH[kind]}${n} ${kind}  `, color: changeColor(kind), bold: true });
  }
  rows.push({ segs: head });
  if (cmp.depsAdded || cmp.depsRemoved) {
    rows.push({ segs: [{ text: `  dependencies  `, color: theme.muted }, { text: `+${cmp.depsAdded}`, color: theme.diffAdd, bold: true }, { text: " " }, { text: `−${cmp.depsRemoved}`, color: theme.diffRemove, bold: true }] });
  }
  rows.push({ segs: [] });
  for (const c of cmp.changes.slice(0, 10)) {
    const where = `${c.path}:${c.line}`;
    const name = shortSymbol(c.symbol);
    const room = Math.max(4, inner - 4 - cellWidth(name) - 2);
    rows.push({
      segs: [
        { text: ` ${CHANGE_GLYPH[c.change] ?? "·"} `, color: changeColor(c.change), bold: true },
        { text: name, color: theme.text, bold: true },
        { text: "  " },
        { text: truncateCellsStart(where, room), color: theme.border },
      ],
    });
  }
  if (cmp.changes.length > 10) rows.push({ segs: [{ text: `   … ${cmp.changes.length - 10} more`, color: theme.muted, italic: true }] });
  if (cmp.commitSubjects.length) {
    rows.push({ segs: [] });
    for (const c of cmp.commitSubjects.slice(0, 4)) {
      rows.push({ segs: [{ text: `  ${shortCommit(c.sha)} `, color: theme.warning }, { text: truncateCells(c.subject, Math.max(4, inner - 11)), color: theme.secondary }] });
    }
  }
  return rows;
}

function seraphContextRows(body: SeraphBody, inner: number): BodyRow[] {
  const rows: BodyRow[] = [];
  const meta = [body.scope, body.commit ? shortCommit(body.commit) : ""].filter(Boolean).join(" · ");
  if (meta) rows.push({ segs: [{ text: "⬡ ", color: theme.accent }, { text: meta, color: theme.muted }] });
  if (body.mode === "worktree") {
    rows.push({ segs: [{ text: `  ${body.paths?.length ?? 0} changed paths`, color: theme.text, bold: true }] });
    for (const p of (body.paths ?? []).slice(0, 12)) rows.push({ segs: [{ text: "  · ", color: theme.warning }, { text: truncateCells(p, Math.max(4, inner - 4)), color: theme.secondary }] });
    if (!(body.paths?.length)) rows.push({ segs: [{ text: "  ◌ working tree is clean", color: theme.muted, italic: true }] });
    for (const note of body.summary ?? []) if (note !== body.scope) rows.push({ segs: [{ text: `  ${truncateCells(note, Math.max(4, inner - 2))}`, color: theme.muted }] });
    return rows;
  }
  if (body.mode === "map") {
    rows.push({ segs: [{ text: `  ${body.files?.length ?? 0} shown of ${body.totalFiles ?? body.files?.length ?? 0} files`, color: theme.text, bold: true }] });
    for (const file of (body.files ?? []).slice(0, 12)) {
      rows.push({ segs: [{ text: "  ▸ ", color: theme.accent }, { text: truncateCells(file.path, Math.max(4, Math.floor(inner * 0.42))), color: theme.diffHunk, bold: true }, { text: ` ${truncateCells(file.detail, Math.max(4, inner - Math.floor(inner * 0.42) - 5))}`, color: theme.secondary }] });
    }
    if (body.subdirectories?.length) rows.push({ segs: [{ text: `  directories: ${truncateCells(body.subdirectories.slice(0, 6).join(", "), Math.max(4, inner - 15))}`, color: theme.muted }] });
    if (body.truncated) rows.push({ segs: [{ text: "  … map truncated; narrow the path or raise limits", color: theme.warning, italic: true }] });
    return rows;
  }
  if (body.mode === "context") {
    rows.push({ segs: [{ text: `  ${body.evidence?.length ?? 0} search hits · ${body.paths?.length ?? 0} changed paths · ${body.files?.length ?? 0} impact links`, color: theme.text, bold: true }] });
    for (const item of (body.evidence ?? []).slice(0, 6)) {
      const symbol = item.symbol || item.kind || "code";
      rows.push({ segs: [{ text: "  ◈ ", color: theme.accentBright }, { text: truncateCells(symbol, Math.max(4, inner - item.path.length - 12)), color: theme.text, bold: true }, { text: `  ${truncateCells(`${item.path}:${item.startLine}-${item.endLine}`, Math.max(4, inner - symbol.length - 7))}`, color: theme.diffHunk }] });
    }
    for (const file of (body.files ?? []).slice(0, 5)) rows.push({ segs: [{ text: `  · ${truncateCells(file.detail, 16)} `, color: theme.muted }, { text: truncateCells(file.path, Math.max(4, inner - 20)), color: theme.secondary }] });
    for (const note of body.summary ?? []) rows.push({ segs: [{ text: `  ${truncateCells(note, Math.max(4, inner - 2))}`, color: note.includes("truncated") ? theme.warning : theme.muted }] });
    if (body.coverageNote) rows.push({ segs: [{ text: `  ${truncateCells(body.coverageNote, Math.max(4, inner - 2))}`, color: theme.muted, italic: true }] });
    return rows;
  }
  if (body.mode === "impact") {
    rows.push({ segs: [{ text: `  ${body.paths?.length ?? 0} changed paths · ${body.files?.length ?? 0} affected items`, color: theme.text, bold: true }] });
    for (const p of (body.paths ?? []).slice(0, 6)) rows.push({ segs: [{ text: `  ~ ${truncateCells(p, Math.max(4, inner - 4))}`, color: theme.warning }] });
    for (const item of (body.files ?? []).slice(0, 12)) rows.push({ segs: [{ text: `  ${truncateCells(item.detail, 20)} `, color: theme.accent }, { text: truncateCells(item.path, Math.max(4, inner - 24)), color: theme.secondary }] });
    for (const note of body.summary ?? []) rows.push({ segs: [{ text: `  ${truncateCells(note, Math.max(4, inner - 2))}`, color: theme.warning }] });
    if (body.coverageNote) rows.push({ segs: [{ text: `  ${truncateCells(body.coverageNote, Math.max(4, inner - 2))}`, color: theme.muted, italic: true }] });
  }
  return rows;
}

function seraphBodyRows(card: CardModel, inner: number): BodyRow[] {
  if (card.body.type !== "seraph") return [];
  const body = card.body;
  if (body.mode === "deps") return seraphDepsRows(body, inner);
  if (body.mode === "compare") return seraphCompareRows(body, inner);
  if (["map", "impact", "context", "worktree"].includes(body.mode)) return seraphContextRows(body, inner);
  const rows = seraphIndexRows(card, inner);
  if (body.mode === "index") return rows;
  if (body.mode === "history" && body.commits.length > 1) {
    const segs: Seg[] = [{ text: "  across ", color: theme.muted }];
    body.commits.forEach((commit, i) => {
      if (i > 0) segs.push({ text: " ", color: theme.muted });
      segs.push({ text: shortCommit(commit), color: commitColor(commit, body.commits), bold: true });
    });
    rows.push({ segs });
  }
  if (body.hits.length === 0) {
    rows.push({ segs: [{ text: "◌ no matching code", color: theme.muted, italic: true }] });
    return rows;
  }
  if (rows.length > 0) rows.push({ segs: [] });
  const showCommit = body.mode !== "search" && body.mode !== "symbol";
  body.hits.forEach((hit, i) => {
    rows.push(...seraphHitRows(hit, i + 1, inner, body.commits, showCommit, i === 0 || (body.mode === "history" && i < 3), body.mode !== "symbol"));
  });
  return rows;
}


function textBody(card: CardModel, inner: number): BodyRow[] {
  if (card.body.type !== "text") return [];
  if (card.body.lines.length === 0) {
    return [{ segs: [{ text: "(no output)", color: theme.muted, italic: true }] }];
  }
  return card.body.lines.flatMap((line) =>
    wrapCells(line.text, inner).map((part) => ({
      segs: [{ text: part, color: line.error ? theme.error : theme.secondary }],
    }))
  );
}

function cardLines(card: CardModel, width: number, open: boolean, meta: RowMeta, now: number = Date.now()): RightLine[] {
  const id = `card_${card.stepId}`;
  const verb = card.verb.padEnd(Math.min(VERB_WIDTH, Math.max(card.verb.length, 5)));
  const vColor = verbColor(card.verb, card.failed);
  const status = statusSegs(card);
  const statusW = segsWidth(status);

  if (!open) {
    const marker = card.failed ? "✕ " : card.running ? "◌ " : "▸ ";
    const targetRoom = width - 2 - cellWidth(verb) - 1 - (statusW ? statusW + 2 : 0);
    const target = fitTarget(card, targetRoom);
    const gap = Math.max(1, width - 2 - cellWidth(verb) - 1 - cellWidth(target) - statusW);
    const summary = row(
        `${id}_folded`,
        [
          { text: marker, color: card.failed ? theme.error : theme.border },
          { text: verb, color: vColor },
          { text: " " },
          { text: target, color: theme.muted },
          { text: " ".repeat(gap) },
          ...status,
        ],
        width,
        meta
      );
    let preview: { text: string; color?: string } | undefined;
    if (card.body.type === "text" && card.body.lines[0]) {
      preview = { text: card.body.lines[0].text, color: card.body.lines[0].error ? theme.error : theme.text };
    } else if (card.body.type === "code" && card.body.lines[0]) {
      preview = { text: card.body.lines[0], color: theme.text };
    } else if (card.body.type === "diff") {
      const changed = card.body.rows.find((line) => line.kind === "add" || line.kind === "del");
      if (changed) preview = { text: changed.text, color: changed.kind === "add" ? theme.diffAdd : theme.diffRemove };
    } else if (card.body.type === "seraph" && card.body.hits[0]) {
      const hit = card.body.hits[0];
      preview = { text: `◈ 1 ${shortSymbol(hit.symbol || hit.path)}  ${hit.path}:${hit.startLine}-${hit.endLine}`, color: theme.accentBright };
    }
    return preview
      ? [
          summary,
          row(`${id}_preview`, [
            { text: "  · ", color: theme.border },
            { text: truncateCells(preview.text, Math.max(8, width - 6)), color: preview.color },
          ], width, meta),
        ]
      : [summary];
  }

  const border = card.failed ? theme.error : card.running ? theme.accent : theme.border;
  const inner = Math.max(1, width - 4);

  const fixed = 2 + cellWidth(verb) + 1 + (statusW ? 1 + statusW : 0) + 2 + 1;
  const target = fitTarget(card, width - fixed - 1);
  const fill = Math.max(1, width - fixed - cellWidth(target));
  const header = row(
    `${id}_top`,
    [
      { text: "╭ ", color: border },
      { text: verb, color: vColor, bold: true },
      { text: " " },
      { text: target, color: theme.text, bold: true },
      { text: " " + "─".repeat(fill), color: border },
      ...(statusW ? [{ text: " " }, ...status] : []),
      { text: " ╮", color: border },
    ],
    width,
    meta
  );

  let body: BodyRow[] = [];
  let limit: number = BODY_LIMITS.text;
  let keepTail = false;
  switch (card.body.type) {
    case "diff":
      body = diffBody(card, inner);
      limit = BODY_LIMITS.diff;
      break;
    case "code":
      body = codeBody(card, inner);
      limit = BODY_LIMITS.code;
      break;
    case "text":
      body = textBody(card, inner);
      keepTail = card.body.keep === "tail";
      break;
    case "seraph":
      body = seraphBodyRows(card, inner);
      limit = BODY_LIMITS.seraph;
      break;
    case "none":
      body = card.running
        ? card.verb === "seraph" ? seraphScan(inner, now) : [{ segs: [{ text: "⋯", color: theme.muted }] }]
        : [];
  }

  const hidden = Math.max(0, body.length - limit);
  const shown = hidden === 0 ? body : keepTail ? body.slice(-limit) : body.slice(0, limit);
  const lines: RightLine[] = [header];

  if (hidden > 0 && keepTail) {
    const note = `⋯ ${hidden} earlier line${hidden === 1 ? "" : "s"}`;
    lines.push(bodyRow(`${id}_earlier`, { segs: [{ text: note, color: theme.muted, italic: true }] }, width, border, meta));
  }

  const bodyMeta: RowMeta = card.filePath ? { editFilePath: card.filePath } : meta;
  shown.forEach((b, i) => {
    lines.push(bodyRow(`${id}_b${i}`, b, width, border, bodyMeta));
  });

  const more = hidden > 0 && !keepTail ? `${hidden} more line${hidden === 1 ? "" : "s"}` : "";
  const openHint = card.filePath ? "click for full diff" : "";
  const moreNote = more || openHint ? ` ${[more, openHint].filter(Boolean).join(" · ")} ` : "";
  const footerFill = Math.max(0, width - 2 - 1 - cellWidth(moreNote));
  lines.push(
    row(
      `${id}_bottom`,
      [
        { text: "╰─", color: border },
        { text: moreNote, color: theme.muted, italic: true },
        { text: "─".repeat(footerFill), color: border },
        { text: "╯", color: border },
      ],
      width,
      bodyMeta
    )
  );
  return lines;
}

function bodyRow(id: string, b: BodyRow, width: number, border: string, meta: RowMeta): RightLine {
  const inner = Math.max(1, width - 4);
  const used = Math.min(inner, segsWidth(b.segs));
  return row(
    id,
    [
      { text: "│ ", color: border },
      ...b.segs,
      { text: " ".repeat(Math.max(0, inner - used)), bg: b.bg },
      { text: " │", color: border },
    ],
    width,
    meta
  );
}

interface StripGroup {
  verb: string;
  targets: string[];
  running: boolean;
  result: string;
  failed: boolean;
  items: QuietItem[];
}

function groupQuiet(items: QuietItem[]): StripGroup[] {
  const groups: StripGroup[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.verb === item.verb && item.verb !== "search") {
      last.targets.push(item.target);
      last.items.push(item);
      last.running ||= item.running;
      if (item.result) last.result = item.result;
      last.failed ||= item.failed;
    } else {
      groups.push({ verb: item.verb, targets: [item.target], running: item.running, result: item.result, failed: item.failed, items: [item] });
    }
  }
  return groups;
}

function stripLines(items: QuietItem[], width: number, open: boolean, meta: RowMeta, idBase: string): RightLine[] {
  if (open) {
    return items.flatMap((item, i) => {
      const verb = item.verb.padEnd(8);
      const result = item.running ? "running" : item.result;
      const targetRoom = width - 2 - verb.length - (result ? cellWidth(result) + 2 : 0);
      const target = truncateCells(item.target, targetRoom);
      const gap = Math.max(1, width - 2 - verb.length - cellWidth(target) - cellWidth(result));
      const itemMeta: RowMeta = { toolId: item.stepId, toolModalId: item.stepId };
      const rows = [row(
        `${idBase}_d${i}`,
        [
          { text: "  " },
          { text: verb, color: item.failed ? theme.error : item.running ? theme.accentBright : theme.secondary, bold: true },
          { text: target, color: theme.secondary },
          { text: " ".repeat(gap) },
          { text: result, color: item.failed ? theme.error : item.running ? theme.accent : theme.diffAdd },
        ],
        width,
        itemMeta
      )];
      const outputWidth = Math.max(8, width - 6);
      const preview = item.output[0];
      const previews = preview ? [row(
        `${idBase}_d${i}_preview`,
        [
          { text: "    · ", color: theme.border },
          { text: truncateCells(preview, outputWidth), color: item.failed ? theme.error : theme.text },
        ],
        width,
        itemMeta
      )] : [];
      rows.push(...previews);
      if (item.outputMore || item.output.length > 1) {
        rows.push(row(`${idBase}_d${i}_more`, [{ text: "    · click for full output modal", color: theme.muted, italic: true }], width, { ...itemMeta, toolModalId: item.stepId }));
      } else if (!item.running && item.output.length === 0) {
        rows.push(row(`${idBase}_d${i}_empty`, [{ text: "    · no output", color: theme.muted, italic: true }], width, itemMeta));
      }
      return rows;
    });
  }

  const groups = groupQuiet(items);
  const units = groups.map((g) => {
    const search = g.verb === "search" && g.items[0]?.result ? ` ${g.items[0].result.split(" · ")[0]}` : "";
    const verbLabel = g.items.length > 1 ? `${g.verb} ×${g.items.length}` : g.verb;
    const targets = g.targets.length > 2
      ? `${g.targets.slice(0, 2).join(", ")} +${g.targets.length - 2}`
      : g.targets.join(", ");
    return [
      { text: verbLabel, color: g.failed ? theme.error : g.running ? theme.accentBright : theme.secondary, bold: true },
      { text: " " },
      { text: targets + search, color: theme.secondary },
      ...(g.running ? [{ text: " …", color: theme.accent }] : g.result && g.verb !== "search" ? [{ text: ` · ${g.result}`, color: g.failed ? theme.error : theme.diffAdd }] : []),
    ] as Seg[];
  });

  const room = width - 2;
  const packed: Seg[][] = [[]];
  let lineW = 0;
  for (const unit of units) {
    const unitW = segsWidth(unit);
    const sepW = lineW > 0 ? 3 : 0;
    if (lineW > 0 && lineW + sepW + unitW > room) {
      packed.push([]);
      lineW = 0;
    }
    const current = packed[packed.length - 1];
    if (lineW > 0) {
      current.push({ text: " · ", color: theme.border });
      lineW += 3;
    }
    current.push(...unit);
    lineW += unitW;
  }

  let lines = packed;
  if (packed.length > STRIP_MAX_LINES) {
    const remaining = packed.slice(STRIP_MAX_LINES - 1).reduce((n, segs) => n + segs.filter((s) => s.color === theme.muted).length, 0);
    lines = packed.slice(0, STRIP_MAX_LINES - 1);
    lines.push([{ text: `+ ${remaining} more · click to list`, color: theme.muted, italic: true }]);
  }

  const summaryRows = lines.map((segs, i) => row(`${idBase}_${i}`, [{ text: "  " }, ...segs], width, meta));
  if (items.length === 1 && items[0].output[0]) {
    const item = items[0];
    const previewWidth = Math.max(8, width - 6);
    summaryRows.push(row(
      `${idBase}_preview`,
      [
        { text: "    · ", color: theme.border },
        { text: truncateCells(item.output[0], previewWidth), color: item.failed ? theme.error : theme.text },
      ],
      width,
      { toolId: item.stepId, toolModalId: item.stepId }
    ));
  }
  return summaryRows;
}

type Block = { type: "strip"; id: string; items: QuietItem[] } | { type: "card"; id: string; card: CardModel };

function toBlocks(steps: ThreadStep[], cwd: string, now: number): Block[] {
  const blocks: Block[] = [];
  let quietItems: QuietItem[] = [];
  const flushQuiet = () => {
    if (quietItems.length === 0) return;
    blocks.push({ type: "strip", id: `inspect_${quietItems[0].stepId}`, items: quietItems });
    quietItems = [];
  };

  for (const step of steps) {
    if (step.type !== "tool") continue;
    const model = describeStep(step, cwd, now);
    if (model.kind === "card") {
      flushQuiet();
      blocks.push({ type: "card", id: step.id, card: model.card });
      continue;
    }
    quietItems.push(model.item);
  }
  flushQuiet();
  return blocks;
}

function renderBlock(block: Block, open: boolean, width: number, now: number = Date.now()): RightLine[] {
  const meta: RowMeta = { toolId: block.id };
  if (block.type === "strip") return stripLines(block.items, width, open, meta, `strip_${block.id}`);
  return cardLines(block.card, width, open, meta, now);
}

function renderTreeBlock(block: Block, open: boolean, width: number, isLast: boolean, now: number = Date.now()): RightLine[] {
  const branchWidth = 2;
  const lines = renderBlock(block, open, Math.max(8, width - branchWidth), now);
  return lines.map((line, index) => {
    const branch = index === 0 ? `${isLast ? "└" : "├"} ` : `${isLast ? " " : "│"} `;
    return {
      ...line,
      node: (
        <Text backgroundColor={theme.bg} wrap="truncate-end">
          <Text color={theme.border}>{branch}</Text>
          {line.node}
        </Text>
      ),
    };
  });
}

function indentLines(lines: RightLine[], prefix: string): RightLine[] {
  return lines.map((line) => ({
    ...line,
    node: (
      <Text backgroundColor={theme.bg} wrap="truncate-end">
        <Text color={theme.border}>{prefix}</Text>
        {line.node}
      </Text>
    ),
  }));
}

function cardStepLines(stepId: string, card: CardModel, width: number, now: number): RightLine[] {
  const meta: RowMeta = { toolId: stepId };
  return indentLines(cardLines(card, Math.max(8, width - 2), false, meta, now), "  ");
}

function quietGroupLines(items: QuietItem[], width: number, toggledIds: Set<string>): RightLine[] {
  if (items.length === 0) return [];
  if (items.length === 1) {
    return indentLines(stripLines(items, Math.max(8, width - 2), true, {}, `tool_${items[0].stepId}`), "  ");
  }
  const groupId = `inspect_${items[0].stepId}`;
  const open = toggledIds.has(groupId);
  const meta: RowMeta = { toolId: groupId };
  return indentLines(stripLines(items, Math.max(8, width - 2), open, meta, groupId), "  ");
}

function promptExcerpt(prompt: string): string {
  return prompt.replace(/\s+/g, " ").trim();
}

function responseExcerpt(response: string): string {
  return promptExcerpt(response
    .replace(/```mermaid[\s\S]*?```/gi, "Diagram")
    .replace(/```[^\n]*\n[\s\S]*?```/g, "Code block")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|`/g, ""));
}

function turnStats(steps: ThreadStep[]): { calls: number; failed: number } {
  const tools = steps.filter((s) => s.type === "tool");
  return { calls: tools.length, failed: tools.filter((s) => s.isError).length };
}

function turnSummary(thread: Thread, width: number, open: boolean, now: number): RightLine {
  const { calls, failed } = turnStats(thread.steps);
  const tail = calls === 0
    ? " · no tools called"
    : ` · ${calls} call${calls === 1 ? "" : "s"}${failed ? ` · ${failed} failed` : ""}`;
  const pulse = ["◴", "◷", "◶", "◵"][Math.floor(now / 1000) % 4];
  const activity = thread.status === "running" ? `${pulse} ` : "";
  const head = `${open ? "▾" : "▸"} ${activity}phase ${thread.index} · `;
  const excerpt = truncateCells(promptExcerpt(thread.prompt), Math.max(4, width - cellWidth(head) - cellWidth(tail)));
  return row(
    `turn_${thread.id}`,
    [
      { text: head, color: theme.muted },
      { text: excerpt, color: theme.secondary },
      { text: tail, color: failed ? theme.error : theme.muted },
    ],
    width,
    { threadId: thread.id }
  );
}

function changesLine(edits: FileEditRecord[], width: number, cwd: string): RightLine | null {
  if (edits.length === 0) return null;
  const byFile = new Map<string, { added: number; removed: number }>();
  for (const e of edits) {
    const cur = byFile.get(e.filePath) ?? { added: 0, removed: 0 };
    cur.added += e.linesAdded;
    cur.removed += e.linesRemoved;
    byFile.set(e.filePath, cur);
  }
  let added = 0;
  let removed = 0;
  for (const v of byFile.values()) {
    added += v.added;
    removed += v.removed;
  }
  const files = byFile.size;
  const label = files === 1 ? relativePath(edits[edits.length - 1].filePath, cwd) : `${files} files changed`;
  const cta = "review ›";
  const stats: Seg[] = [
    { text: `+${added}`, color: theme.diffAdd, bold: true },
    { text: " " },
    { text: `−${removed}`, color: theme.diffRemove, bold: true },
  ];
  const labelRoom = width - 4 - segsWidth(stats) - 2 - cta.length - 1;
  const shownLabel = files === 1 ? truncateCellsStart(label, labelRoom) : truncateCells(label, labelRoom);
  const gap = Math.max(1, width - 4 - cellWidth(shownLabel) - 2 - segsWidth(stats) - cta.length);
  return row(
    "changes_summary",
    [
      { text: "  ◇ ", color: theme.accent },
      { text: shownLabel, color: theme.text, bold: true },
      { text: "  " },
      ...stats,
      { text: " ".repeat(gap) },
      { text: cta, color: theme.accent },
    ],
    width,
    { editFilePath: edits[edits.length - 1].filePath }
  );
}

function focusedBlockId(steps: ThreadStep[], blocks: Block[]): string | undefined {
  const running = steps.filter((s) => s.type === "tool" && s.isRunning);
  if (running.length > 0) {
    const blockIds = new Set(blocks.map((b) => b.id));
    return running.map((s) => s.id).reverse().find((id) => blockIds.has(id));
  }
  return blocks[blocks.length - 1]?.id;
}

function detailedQuietGroupLines(
  items: QuietItem[],
  width: number,
  toggledIds: Set<string>,
  now: number
): RightLine[] {
  if (items.length === 0) return [];
  const lines: RightLine[] = [];
  const treeGutter = "│  ";
  const innerW = Math.max(16, width - cellWidth(treeGutter));

  if (items.length === 1) {
    const item = items[0];
    const isExpanded = toggledIds.has(item.stepId);
    const tGlyph = getToolGlyph(item.verb, item.target);
    const sGlyph = item.failed ? (glyphs.error || "✖") : item.running ? (glyphs.running || "◌") : (glyphs.success || "✔");
    const sColor = item.failed ? theme.error : item.running ? theme.accentBright : theme.diffAdd;
    const vColor = verbColor(item.verb, item.failed);
    const result = item.running ? "running" : item.result;

    const fixed = 3 + 2 + cellWidth(tGlyph) + 1 + item.verb.length + 1 + (result ? cellWidth(result) + 1 : 0);
    const targetRoom = Math.max(4, innerW - fixed);
    const shownTarget = truncateCells(item.target, targetRoom);
    const gap = Math.max(1, innerW - 3 - 2 - cellWidth(tGlyph) - 1 - cellWidth(item.verb) - 1 - cellWidth(shownTarget) - (result ? cellWidth(result) : 0));

    lines.push(row(`activity_quiet_${item.stepId}`, [
      { text: treeGutter, color: theme.border },
      { text: "├─ ", color: theme.border },
      { text: `${sGlyph} `, color: sColor },
      { text: `${tGlyph} `, color: vColor },
      { text: item.verb, color: vColor, bold: true },
      { text: " " },
      { text: shownTarget, color: theme.text },
      { text: " ".repeat(gap) },
      ...(result ? [{ text: result, color: sColor }] : []),
    ], width, { toolId: item.stepId, toolModalId: item.stepId }));

    if (item.failed && item.output[0]) {
      lines.push(row(`activity_quiet_${item.stepId}_err`, [
        { text: treeGutter, color: theme.border },
        { text: "│   └─ ", color: theme.border },
        { text: `${glyphs.error || "✖"} `, color: theme.error },
        { text: truncateCells(item.output[0], Math.max(8, innerW - 8)), color: theme.error },
      ], width, { toolId: item.stepId, toolModalId: item.stepId }));
    } else if (isExpanded) {
      const outLines = item.output.length > 0 ? item.output : ["(no output)"];
      for (let i = 0; i < Math.min(outLines.length, 6); i++) {
        lines.push(row(`activity_quiet_${item.stepId}_out_${i}`, [
          { text: treeGutter, color: theme.border },
          { text: "│   │  ", color: theme.border },
          { text: truncateCells(outLines[i], Math.max(8, innerW - 8)), color: theme.secondary },
        ], width, { toolId: item.stepId, toolModalId: item.stepId }, theme.bg));
      }
      if (item.outputMore || item.output.length > 6) {
        lines.push(row(`activity_quiet_${item.stepId}_more`, [
          { text: treeGutter, color: theme.border },
          { text: "│   │  · click for full output modal", color: theme.muted, italic: true },
        ], width, { toolModalId: item.stepId }, theme.bg));
      }
    }
    return lines;
  }

  // Multiple quiet items: Group them!
  const groupId = `inspect_${items[0].stepId}`;
  const isOpen = toggledIds.has(groupId);
  const totalFailed = items.filter((i) => i.failed).length;
  const isRunning = items.some((i) => i.running);
  const topVerb = items[0].verb;
  const tGlyph = getToolGlyph(topVerb, items[0].target);
  const sGlyph = totalFailed > 0 ? (glyphs.error || "✖") : isRunning ? (glyphs.running || "◌") : (glyphs.success || "✔");
  const sColor = totalFailed > 0 ? theme.error : isRunning ? theme.accentBright : theme.diffAdd;

  const countLabel = `${topVerb} ×${items.length}`;
  const statusNote = totalFailed > 0 ? `${totalFailed} failed` : isRunning ? "running" : `${items.length} calls`;
  const toggleHint = isOpen ? "▾" : "▸";

  const gap = Math.max(1, innerW - 3 - 2 - cellWidth(toggleHint) - 1 - cellWidth(sGlyph) - 1 - cellWidth(tGlyph) - 1 - cellWidth(countLabel) - cellWidth(statusNote) - 1);

  lines.push(row(`activity_group_${groupId}`, [
    { text: treeGutter, color: theme.border },
    { text: "├─ ", color: theme.border },
    { text: `${toggleHint} `, color: theme.muted },
    { text: `${sGlyph} `, color: sColor },
    { text: `${tGlyph} `, color: verbColor(topVerb, totalFailed > 0) },
    { text: countLabel, color: totalFailed > 0 ? theme.error : theme.secondary, bold: true },
    { text: " ".repeat(gap) },
    { text: statusNote, color: totalFailed > 0 ? theme.error : theme.muted },
  ], width, { toolId: groupId }, theme.bg));

  if (isOpen) {
    items.forEach((item, idx) => {
      const isLast = idx === items.length - 1;
      const branch = isLast ? "└── " : "├── ";
      const iVerb = item.verb.padEnd(6);
      const iRes = item.running ? "running" : item.result;
      const iGlyph = getToolGlyph(item.verb, item.target);
      const isItemFailed = item.failed;
      const isItemRunning = item.running;
      const iStatusGlyph = isItemFailed ? (glyphs.error || "✖") : isItemRunning ? (glyphs.running || "◌") : (glyphs.success || "✔");
      const iStatusColor = isItemFailed ? theme.error : isItemRunning ? theme.accentBright : theme.diffAdd;

      const iFixed = 3 + 4 + 2 + cellWidth(iGlyph) + 1 + iVerb.length + 1 + (iRes ? cellWidth(iRes) + 1 : 0);
      const targetRoom = Math.max(4, innerW - iFixed);
      const shownTarget = truncateCells(item.target, targetRoom);
      const iGap = Math.max(1, innerW - 3 - 4 - 2 - cellWidth(iGlyph) - 1 - cellWidth(iVerb) - 1 - cellWidth(shownTarget) - (iRes ? cellWidth(iRes) : 0));

      lines.push(row(`activity_quiet_child_${item.stepId}`, [
        { text: treeGutter, color: theme.border },
        { text: "│  ", color: theme.border },
        { text: branch, color: theme.border },
        { text: `${iStatusGlyph} `, color: iStatusColor },
        { text: `${iGlyph} `, color: verbColor(item.verb, isItemFailed) },
        { text: iVerb, color: isItemFailed ? theme.error : theme.secondary, bold: true },
        { text: " " },
        { text: shownTarget, color: theme.text },
        { text: " ".repeat(iGap) },
        ...(iRes ? [{ text: iRes, color: iStatusColor }] : []),
      ], width, { toolId: item.stepId, toolModalId: item.stepId }));

      if (isItemFailed && item.output[0]) {
        lines.push(row(`activity_quiet_child_${item.stepId}_err`, [
          { text: treeGutter, color: theme.border },
          { text: "│  ", color: theme.border },
          { text: "│   └─ ", color: theme.border },
          { text: `${glyphs.error || "✖"} `, color: theme.error },
          { text: truncateCells(item.output[0], Math.max(8, innerW - 12)), color: theme.error },
        ], width, { toolId: item.stepId, toolModalId: item.stepId }));
      }
    });
  }

  return lines;
}

function detailedCardLines(
  stepId: string,
  card: CardModel,
  width: number,
  now: number,
  toggledIds: Set<string>
): RightLine[] {
  const lines: RightLine[] = [];
  const treeGutter = "│  ";
  const innerW = Math.max(16, width - cellWidth(treeGutter));
  const isExpanded = toggledIds.has(stepId);

  if (isExpanded) {
    const branchWidth = 6;
    const innerCardW = Math.max(8, width - branchWidth);
    const boxedLines = cardLines(card, innerCardW, true, { toolId: stepId, toolModalId: stepId }, now);
    boxedLines.forEach((bLine, i) => {
      const branch = i === 0 ? "├─ " : "│  ";
      lines.push({
        ...bLine,
        toolModalId: stepId,
        node: (
          <Text wrap="truncate-end">
            <Text color={theme.border}>{treeGutter}</Text>
            <Text color={theme.border}>{branch}</Text>
            {bLine.node}
          </Text>
        ),
      });
    });
    return lines;
  }

  const tGlyph = getToolGlyph(card.verb, card.target);
  const sGlyph = card.failed ? (glyphs.error || "✖") : card.running ? (glyphs.running || "◌") : (glyphs.success || "✔");
  const sColor = card.failed ? theme.error : card.running ? theme.accentBright : theme.diffAdd;
  const vColor = verbColor(card.verb, card.failed);
  const status = statusSegs(card);
  const statusW = segsWidth(status);

  const fixed = 3 + 2 + cellWidth(tGlyph) + 1 + card.verb.length + 1 + (statusW ? statusW + 1 : 0);
  const targetRoom = Math.max(4, innerW - fixed);
  const target = fitTarget(card, targetRoom);
  const gap = Math.max(1, innerW - 3 - 2 - cellWidth(tGlyph) - 1 - cellWidth(card.verb) - 1 - cellWidth(target) - statusW);

  lines.push(row(`activity_card_${stepId}`, [
    { text: treeGutter, color: theme.border },
    { text: "├─ ", color: theme.border },
    { text: `${sGlyph} `, color: sColor },
    { text: `${tGlyph} `, color: vColor },
    { text: card.verb, color: vColor, bold: true },
    { text: " " },
    { text: target, color: theme.text },
    { text: " ".repeat(gap) },
    ...status,
  ], width, { toolId: stepId, toolModalId: stepId }));

  let preview: { text: string; color?: string } | undefined;
  if (card.body.type === "text" && card.body.lines[0]) {
    preview = { text: card.body.lines[0].text, color: card.body.lines[0].error ? theme.error : theme.text };
  } else if (card.body.type === "code" && card.body.lines[0]) {
    preview = { text: card.body.lines[0], color: theme.text };
  } else if (card.body.type === "diff") {
    const changed =
      card.body.rows.find((line) => line.kind === "add") ??
      card.body.rows.find((line) => line.kind === "del");
    if (changed) {
      preview = {
        text: `${changed.kind === "add" ? "+" : "-"} ${changed.text}`,
        color: changed.kind === "add" ? theme.diffAdd : theme.muted,
      };
    }
  } else if (card.body.type === "seraph" && card.body.hits[0]) {
    const hit = card.body.hits[0];
    preview = { text: `◈ 1 ${shortSymbol(hit.symbol || hit.path)}  ${hit.path}:${hit.startLine}-${hit.endLine}`, color: theme.accentBright };
  }

  if (card.running) {
    const barW = Math.min(16, Math.max(8, innerW - 14));
    const blockWidth = Math.min(4, Math.max(2, Math.floor(barW / 4)));
    const travel = Math.max(1, barW - blockWidth);
    const tick = Math.floor(now / 100) % (travel * 2);
    const offset = tick <= travel ? tick : travel * 2 - tick;
    const ascii = getGlyphMode() === "ascii";
    const filled = ascii ? "/" : "▰";
    const empty = ascii ? "-" : "▱";
    const loader: Seg[] = Array.from({ length: barW }, (_, index) => ({
      text: index >= offset && index < offset + blockWidth ? filled : empty,
      color: index >= offset && index < offset + blockWidth ? theme.accentBright : theme.border,
      bold: index >= offset && index < offset + blockWidth,
    }));
    lines.push(row(`activity_card_${stepId}_running_bar`, [
      { text: treeGutter, color: theme.border },
      { text: "│   └─ ", color: theme.border },
      ...loader,
      { text: " running", color: theme.muted, italic: true },
    ], width, { toolId: stepId, toolModalId: stepId }));
  } else if (preview) {
    const isErr = card.failed;
    const prefix = isErr ? "│   └─ ✖ " : "│   · ";
    const prefixColor = isErr ? theme.error : theme.border;
    const pRoom = Math.max(8, innerW - cellWidth(prefix) - 2);
    lines.push(row(`activity_card_${stepId}_prev`, [
      { text: treeGutter, color: theme.border },
      { text: prefix, color: prefixColor },
      { text: truncateCells(preview.text, pRoom), color: isErr ? theme.error : preview.color ?? theme.muted },
    ], width, { toolId: stepId, toolModalId: stepId }));
  }

  return lines;
}

function detailedActivityLines(
  threads: Thread[],
  width: number,
  now: number,
  cwd: string,
  toggledIds: Set<string>,
  openedTurnIds?: Set<string>,
  edits?: FileEditRecord[]
): RightLine[] {
  const lines: RightLine[] = [];
  if (threads.length === 0) {
    return [
      row("activity_wait", [{ text: `  ${glyphs.clock || "◌"} waiting for a task`, color: theme.muted }], width)
    ];
  }

  const completedCount = threads.filter((thread) => thread.status !== "running").length;
  const allOpen = Boolean(openedTurnIds?.has("__all_completed_tasks__"));
  if (completedCount > 0) {
    const title = `${glyphs.folder || "▤"} TASKS ${threads.length}`;
    const action = allOpen ? "collapse all" : "expand all";
    const gap = Math.max(1, width - cellWidth(title) - cellWidth(action) - 4);
    lines.push(row("activity_expand_all", [
      { text: "  ", color: theme.border },
      { text: title, color: theme.accentBright, bold: true },
      { text: " ".repeat(gap) },
      { text: action, color: theme.subheading },
      { text: "  " },
    ], width, { threadId: "__all_completed_tasks__" }));
  }

  for (let tIdx = 0; tIdx < threads.length; tIdx++) {
    const thread = threads[tIdx];
    const tools = thread.steps.filter((step) => step.type === "tool");
    const errors = tools.filter((step) => step.isError).length;

    const running = thread.status === "running";
    const isOpen = running
      ? !openedTurnIds?.has(`close_${thread.id}`)
      : allOpen
        ? !openedTurnIds?.has(`close_${thread.id}`)
        : Boolean(openedTurnIds?.has(thread.id));
    const toggleId = running ? `close_${thread.id}` : thread.id;
    const taskLabel = promptExcerpt(thread.prompt) || "Untitled task";

    const sGlyph = thread.status === "running" ? (glyphs.running || "◌") : errors > 0 ? (glyphs.error || "✖") : (glyphs.success || "✔");
    const sColor = thread.status === "running" ? theme.accentBright : errors > 0 ? theme.error : theme.accent;
    const toolStats = `${tools.length} tool${tools.length === 1 ? "" : "s"}${errors ? ` · ${errors} failed` : ""}`;
    const stats = `${thread.status} · ${toolStats}`;

    if (!isOpen) {
      const numTag = `#${thread.index}`.padEnd(5);
      const statusWord =
        thread.status === "aborted"
          ? "stopped"
          : thread.status === "completed"
            ? "done"
            : thread.status;
      const countText = errors > 0
        ? `${tools.length}t · ${errors}err`
        : tools.length > 0
          ? `${tools.length}t`
          : "";
      const rightMeta = countText ? `${countText}  ${statusWord}` : statusWord;
      const metaColWidth = Math.max(8, Math.min(20, rightMeta.length));
      const prefix = `  ${sGlyph} `;
      const titleRoom = Math.max(6, width - cellWidth(prefix) - numTag.length - metaColWidth - 3);
      const title = truncateCells(taskLabel, titleRoom);
      const gap = Math.max(2, width - cellWidth(prefix) - numTag.length - cellWidth(title) - cellWidth(rightMeta));
      const isDim = (thread.status === "aborted" || thread.status === "completed") && tools.length === 0;
      const titleColor = isDim ? theme.muted : theme.text;
      const metaColor = errors > 0
        ? theme.diffRemove
        : thread.status === "running"
          ? theme.accentBright
          : isDim
            ? theme.border
            : theme.muted;
      lines.push(row(`activity_turn_${thread.id}`, [
        { text: prefix, color: isDim ? theme.muted : sColor },
        { text: numTag, color: theme.muted },
        { text: title, color: titleColor },
        { text: " ".repeat(gap) },
        { text: rightMeta, color: metaColor },
      ], width, { threadId: toggleId }, theme.bg));
      continue;
    }

    const headText = ` ▾ ${sGlyph} TASK ${thread.index} · ${truncateCells(taskLabel, Math.max(8, width - cellWidth(stats) - 22))} `;
    const fillHead = Math.max(1, width - 2 - cellWidth(headText) - cellWidth(stats) - 2);
    lines.push(row(`activity_turn_${thread.id}`, [
      { text: "╭─", color: theme.border },
      { text: headText, color: sColor, bold: true },
      { text: "─".repeat(fillHead), color: theme.border },
      { text: ` ${stats} `, color: errors ? theme.error : theme.muted },
      { text: "╮", color: theme.border },
    ], width, { threadId: toggleId }, theme.bg));

    const promptText = promptExcerpt(thread.prompt);
    lines.push(row(`activity_input_${thread.id}`, [
      { text: "│  ", color: theme.border },
      { text: "IN  › ", color: theme.accent, bold: true },
      { text: promptText, color: theme.text },
    ], width, { threadId: toggleId }));

    const reasoning = thread.steps.filter((step) => step.type === "thinking" && step.content?.trim());
    if (reasoning.length) {
      const isReasonOpen = toggledIds.has(`${thread.id}_thinking`);
      const rToggle = isReasonOpen ? "▾ " : "▸ ";
      const brainGlyph = glyphs.brain || "󰧑";
      lines.push(row(`activity_reason_${thread.id}`, [
        { text: "│  ", color: theme.border },
        { text: "├─ ", color: theme.border },
        { text: rToggle, color: theme.muted },
        { text: `${brainGlyph} `, color: theme.muted },
        { text: "THINK  ", color: theme.muted, bold: true },
        { text: `${reasoning.length} reasoning segment${reasoning.length === 1 ? "" : "s"}`, color: theme.secondary },
      ], width, { toolId: `${thread.id}_thinking` }));

      if (isReasonOpen) {
        reasoning.forEach((r, rIdx) => {
          const rLines = wrapCells(r.content || "", Math.max(8, width - 10));
          rLines.slice(0, 4).forEach((rLine, lineIdx) => {
            lines.push(row(`activity_reason_${thread.id}_${rIdx}_${lineIdx}`, [
              { text: "│  │   ", color: theme.border },
              { text: rLine, color: theme.secondary, italic: true },
            ], width, { toolId: `${thread.id}_thinking` }, theme.bg));
          });
        });
      }
    }

    let quietBuffer: QuietItem[] = [];
    const flushQuiet = () => {
      if (quietBuffer.length === 0) return;
      lines.push(...detailedQuietGroupLines(quietBuffer, width, toggledIds, now));
      quietBuffer = [];
    };

    for (const step of thread.steps) {
      if (step.type === "note") {
        flushQuiet();
        const noteGlyph = glyphs.bullet || "󰎤";
        lines.push(row(`activity_note_${step.id}`, [
          { text: "│  ", color: theme.border },
          { text: "├─ ", color: theme.border },
          { text: `${noteGlyph} `, color: theme.accent },
          { text: "NOTE  ", color: theme.accent, bold: true },
          { text: promptExcerpt(step.content ?? ""), color: theme.secondary },
        ], width));
        continue;
      }
      if (step.type !== "tool") continue;
      const model = describeStep(step, cwd, now);
      if (model.kind === "quiet") {
        quietBuffer.push(model.item);
        continue;
      }
      flushQuiet();
      lines.push(...detailedCardLines(step.id, model.card, width, now, toggledIds));
    }
    flushQuiet();

    if (thread.response) {
      lines.push(row(`activity_response_${thread.id}`, [
        { text: "│  ", color: theme.border },
        { text: "└─ ", color: theme.border },
        { text: "OUT ‹ ", color: theme.diffAdd, bold: true },
        { text: responseExcerpt(thread.response), color: theme.text },
      ], width, { threadId: toggleId }));
    } else if (thread.status === "running" && !thread.steps.some((step) => step.isRunning)) {
      const barWidth = Math.min(18, Math.max(8, width - 34));
      const blockWidth = Math.min(4, Math.max(2, Math.floor(barWidth / 4)));
      const travel = Math.max(1, barWidth - blockWidth);
      const tick = Math.floor(now / 100) % (travel * 2);
      const offset = tick <= travel ? tick : travel * 2 - tick;
      const ascii = getGlyphMode() === "ascii";
      const filled = ascii ? "/" : "▰";
      const empty = ascii ? "-" : "▱";
      const loader: Seg[] = Array.from({ length: barWidth }, (_, index) => ({
        text: index >= offset && index < offset + blockWidth ? filled : empty,
        color: index >= offset && index < offset + blockWidth ? theme.accentBright : theme.border,
      }));
      lines.push(row(`activity_wait_${thread.id}`, [
        { text: "│  ", color: theme.border },
        { text: "└─ ", color: theme.border },
        { text: `${glyphs.running || "◌"} `, color: theme.accentBright },
        { text: "working  ", color: theme.muted, italic: true },
        ...loader,
      ], width));
    }

    const footFill = Math.max(0, width - 3);
    lines.push(row(`activity_foot_${thread.id}`, [
      { text: "╰─", color: theme.border },
      { text: "─".repeat(footFill), color: theme.border },
      { text: "╯", color: theme.border },
    ], width, {}, theme.bg));

    lines.push(blank(`activity_gap_${thread.id}`, width));
  }

  if (edits && edits.length > 0) {
    const fLine = changesLine(edits, width, cwd);
    if (fLine) {
      lines.push(fLine);
    }
  }

  return lines;
}

export function buildActivityLines({
  threads,
  edits,
  width,
  toggledIds = new Set(),
  openedTurnIds = new Set(),
  expandLatestTools = false,
  detailed = false,
  cwd = process.cwd(),
  now = Date.now(),
}: ActivityOptions): RightLine[] {
  if (detailed) return detailedActivityLines(threads, width, now, cwd, toggledIds, openedTurnIds, edits);
  const lines: RightLine[] = [];
  const flip = (id: string, byDefault: boolean) => (toggledIds.has(id) ? !byDefault : byDefault);

  if (threads.length === 0) {
    lines.push(blank("empty_0", width));
    lines.push(row("empty_1", [{ text: "  no tool calls yet", color: theme.muted }], width));
    lines.push(
      row("empty_2", [{ text: "  reads, edits and commands show up here", color: theme.border, italic: true }], width)
    );
    return lines;
  }

  const latest = threads[threads.length - 1];
  const earlier = threads.slice(0, -1);

  for (const thread of earlier) {
    const open = openedTurnIds.has(thread.id);
    lines.push(turnSummary(thread, width, open, now));
    if (open && thread.steps.some((s) => s.type === "tool")) {
      const blocks = toBlocks(thread.steps, cwd, now);
      blocks.forEach((block, index) => {
        lines.push(...renderTreeBlock(block, flip(block.id, false), width, index === blocks.length - 1, now));
      });
    }
  }

  const footer = changesLine(edits, width, cwd);
  const latestBlocks = latest.steps.some((s) => s.type === "tool") ? toBlocks(latest.steps, cwd, now) : [];
  const latestOpen = openedTurnIds.has(latest.id);

  lines.push(turnSummary(latest, width, latestOpen, now));
  if (latestOpen && latestBlocks.length > 0) {
    const openBlock = focusedBlockId(latest.steps, latestBlocks);
    latestBlocks.forEach((block, index) => {
      const byDefault = expandLatestTools || block.id === openBlock;
      lines.push(...renderTreeBlock(block, flip(block.id, byDefault), width, index === latestBlocks.length - 1, now));
    });
  } else if (latestBlocks.length > 0) {
    // Keep the entire latest turn visible. Previously only its final tool survived
    // the folded view, so the activity panel appeared empty after short runs.
    const focusedId = focusedBlockId(latest.steps, latestBlocks);
    latestBlocks.forEach((block, index) => {
      const byDefault = block.id === focusedId && block.type === "card" && (block.card.running || block.card.failed);
      lines.push(...renderTreeBlock(block, flip(block.id, byDefault), width, index === latestBlocks.length - 1, now));
    });
  } else if (latest.status === "running") {
    const thinking = latest.steps.find((step) => step.type === "thinking" && step.isRunning);
    const elapsed = thinking?.startTime ? ` · ${Math.floor((now - thinking.startTime) / 1000)}s` : "";
    const phase = latest.isStreaming ? "writing response" : "thinking";
    const pulse = ["◴", "◷", "◶", "◵"][Math.floor(now / 1000) % 4];
    lines.push(row(
      `turn_${latest.id}_phase`,
      [
        { text: `  ${pulse} `, color: theme.accentBright },
        { text: phase, color: theme.secondary, italic: true },
        { text: elapsed, color: theme.muted },
      ],
      width
    ));
  }

  if (footer) {
    lines.push(blank("changes_gap", width));
    lines.push(footer);
  }
  return lines;
}
