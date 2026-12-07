import * as path from "../utils/posixPath";
import type { ThreadStep } from "../core/thread";
import { sanitizeOutputLine } from "./cells";

const QUIET_TOOLS = new Set([
  "read_file",
  "list_dir",
  "grep_code",
  "outline_code",
  "load_skill",
  "record_finding",
]);

export interface QuietItem {
  stepId: string;
  verb: string;
  target: string;
  result: string;
  output: string[];
  outputMore: boolean;
  running: boolean;
  failed: boolean;
}

export interface DiffRow {
  kind: "add" | "del" | "ctx" | "gap";
  lineNo?: number;
  text: string;
}

export interface TextLine {
  text: string;
  error: boolean;
}

export interface SeraphHit {
  path: string;
  symbol: string;
  startLine: number;
  endLine: number;
  commit: string;
  score: number;
  relevance: number;
  lang: string;
  preview: string[];
  views: Record<string, number>;
  versions: string[];
}

export interface SeraphIndexStats {
  commit: string;
  parsedFiles: number;
  reusedChunks: number;
  totalChunks: number;
  ms?: number;
}

export interface SeraphDepChain {
  steps: { kind: string; symbol: string }[];
}

export interface SeraphChange {
  change: string;
  symbol: string;
  path: string;
  line: number;
}

export interface SeraphCompare {
  from: string;
  to: string;
  summary: Record<string, number>;
  changes: SeraphChange[];
  depsAdded: number;
  depsRemoved: number;
  commitSubjects: { sha: string; subject: string }[];
}

export interface SeraphFileEntry {
  path: string;
  detail: string;
  evidence?: string;
}

export interface SeraphContextEvidence {
  path: string;
  symbol: string;
  kind: string;
  startLine: number;
  endLine: number;
  score: number;
}

export interface SeraphBody {
  type: "seraph";
  mode: "search" | "version" | "history" | "index" | "symbol" | "deps" | "compare" | "map" | "impact" | "context" | "worktree";
  hits: SeraphHit[];
  index?: SeraphIndexStats;
  searchMs?: number;
  commits: string[];
  deps?: { root: string; direction: string; chains: SeraphDepChain[] };
  compare?: SeraphCompare;
  scope?: string;
  commit?: string;
  summary?: string[];
  files?: SeraphFileEntry[];
  paths?: string[];
  evidence?: SeraphContextEvidence[];
  subdirectories?: string[];
  truncated?: boolean;
  totalFiles?: number;
  coverageNote?: string;
}

export type CardBody =
  | SeraphBody
  | { type: "diff"; rows: DiffRow[]; lang: string }
  | { type: "code"; lines: string[]; lang: string }
  | { type: "text"; lines: TextLine[]; keep: "head" | "tail" }
  | { type: "none" };

export type CardVerb = "edit" | "write" | "run" | "fetch" | string;

export interface CardModel {
  stepId: string;
  verb: CardVerb;
  target: string;
  targetIsPath: boolean;
  status: string;
  running: boolean;
  failed: boolean;
  added?: number;
  removed?: number;
  filePath?: string;
  body: CardBody;
}

export type StepModel = { kind: "quiet"; item: QuietItem } | { kind: "card"; card: CardModel };

export function relativePath(filePath: string, cwd: string): string {
  if (!path.isAbsolute(filePath)) return filePath.replace(/^\.\//, "");
  const rel = path.relative(cwd, filePath);
  return rel && !rel.startsWith("..") ? rel : filePath;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function cleanCommand(command: string, cwd: string): string {
  let cmd = command.trim();
  for (const prefix of [`cd ${cwd} && `, `cd "${cwd}" && `, `cd '${cwd}' && `]) {
    if (cmd.startsWith(prefix)) cmd = cmd.slice(prefix.length);
  }
  const firstLine = cmd.split("\n")[0];
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  return cmd.includes("\n") ? `${collapsed} …` : collapsed;
}

function outputLines(output: string | undefined): string[] {
  if (!output) return [];
  const lines = output.split("\n").map(sanitizeOutputLine);
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length > 0 && !lines[0].trim()) lines.shift();
  return lines;
}

function errorLines(output: string | undefined): TextLine[] {
  return outputLines(output).map((l) => ({ text: l.replace(/^Error:\s*/, ""), error: true }));
}

function plainLines(output: string | undefined, error: boolean): TextLine[] {
  return outputLines(output).map((text) => ({ text, error }));
}

function bashLines(output: string): TextLine[] {
  const lines: TextLine[] = [];
  let inStderr = false;
  for (const text of outputLines(output)) {
    const marker = text.trim();
    if (marker === "[stderr]") inStderr = true;
    else if (marker === "[stdout]") inStderr = false;
    else if (!/^Command exited with code \d+/.test(text)) lines.push({ text, error: inStderr });
  }
  return lines;
}

function plural(n: number, word: string, pluralWord = `${word}s`): string {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return "";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60_000);
  return `${mins}m ${Math.floor((ms % 60_000) / 1000)}s`;
}

export function parseUnifiedDiff(diffText: string): { rows: DiffRow[]; added: number; removed: number } {
  const all: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let added = 0;
  let removed = 0;
  let inHunk = false;

  for (const raw of diffText.split("\n")) {
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      if (all.length > 0) all.push({ kind: "gap", text: "" });
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("+++") || raw.startsWith("---") || raw.startsWith("\\")) continue;
    const text = sanitizeOutputLine(raw.slice(1));
    if (raw.startsWith("+")) {
      all.push({ kind: "add", lineNo: newNo++, text });
      added++;
    } else if (raw.startsWith("-")) {
      all.push({ kind: "del", lineNo: oldNo++, text });
      removed++;
    } else if (raw.startsWith(" ") || raw === "") {
      if (raw === "" && all.length === 0) continue;
      all.push({ kind: "ctx", lineNo: newNo, text });
      oldNo++;
      newNo++;
    }
  }

  const keep = all.map((row, i) => {
    if (row.kind === "add" || row.kind === "del" || row.kind === "gap") return true;
    const near = (j: number) => all[j] && (all[j].kind === "add" || all[j].kind === "del");
    return near(i - 1) || near(i + 1);
  });
  const rows: DiffRow[] = [];
  all.forEach((row, i) => {
    if (keep[i]) {
      if (row.kind === "gap" && rows[rows.length - 1]?.kind === "gap") return;
      rows.push(row);
    } else if (rows.length > 0 && rows[rows.length - 1].kind !== "gap") {
      rows.push({ kind: "gap", text: "" });
    }
  });
  while (rows[rows.length - 1]?.kind === "gap") rows.pop();
  while (rows[0]?.kind === "gap") rows.shift();
  return { rows, added, removed };
}

function langFor(filePath: string): string {
  return path.extname(filePath).slice(1);
}

function quietItem(step: ThreadStep, cwd: string): QuietItem {
  const args = step.args ?? {};
  const running = Boolean(step.isRunning);
  const out = step.output ?? "";
  const outputLinesList = outputLines(out);
  const output = outputLinesList.slice(0, 6);
  const outputMore = outputLinesList.length > output.length;
  switch (step.name) {
    case "read_file": {
      const file = path.basename(str(args.filePath)) || "file";
      const offset = Number(args.offset);
      const lines = (out.match(/^\d+: /gm) ?? []).length;
      return {
        stepId: step.id,
        verb: "read",
        target: offset > 1 ? `${file}:${offset}` : file,
        result: running ? "" : plural(lines, "line"),
        output,
        outputMore,
        running,
        failed: Boolean(step.isError),
      };
    }
    case "list_dir": {
      const dir = relativePath(str(args.dirPath) || ".", cwd);
      const entries = (out.match(/[├└]──/g) ?? []).length;
      return { stepId: step.id, verb: "list", target: dir.endsWith("/") ? dir : `${dir}/`, result: running ? "" : plural(entries, "entry", "entries"), output, outputMore, running, failed: Boolean(step.isError) };
    }
    case "grep_code": {
      const where = str(args.path) ? ` in ${relativePath(str(args.path), cwd)}` : "";
      const hits = (out.match(/^\s+\d+:/gm) ?? []).length;
      const files = out.split("\n").filter((l) => /^\S.*:$/.test(l)).length;
      const result = running ? "" : hits === 0 ? "no hits" : `${plural(hits, "hit")} · ${plural(files, "file")}`;
      return { stepId: step.id, verb: "search", target: `"${str(args.pattern)}"${where}`, result, output, outputMore, running, failed: Boolean(step.isError) };
    }
    case "outline_code": {
      const symbols = out.match(/(\d+) symbols?\)/);
      return {
        stepId: step.id,
        verb: "outline",
        target: path.basename(str(args.filePath)),
        result: symbols ? plural(Number(symbols[1]), "symbol") : "",
        output,
        outputMore,
        running,
        failed: Boolean(step.isError),
      };
    }
    case "load_skill":
      return { stepId: step.id, verb: "skill", target: str(args.name) || str(args.skill) || "skill", result: "", output, outputMore, running, failed: Boolean(step.isError) };
    case "record_finding":
      return { stepId: step.id, verb: "noted", target: str(args.topic) || "finding", result: "", output, outputMore, running, failed: Boolean(step.isError) };
    default:
      return { stepId: step.id, verb: step.name ?? "tool", target: "", result: "", output, outputMore, running, failed: Boolean(step.isError) };
  }
}

function quietVerbForCard(name: string | undefined): string {
  switch (name) {
    case "read_file":
      return "read";
    case "list_dir":
      return "list";
    case "grep_code":
      return "search";
    case "outline_code":
      return "outline";
    default:
      return name ?? "tool";
  }
}

export function describeStep(step: ThreadStep, cwd: string, now: number = Date.now()): StepModel {
  const args = step.args ?? {};
  const running = Boolean(step.isRunning);
  const failed = Boolean(step.isError);
  const elapsed = running && step.startTime ? now - step.startTime : step.durationMs ?? 0;
  const runningStatus = `running${formatDuration(elapsed) ? ` ${formatDuration(elapsed)}` : ""}`;

  if (QUIET_TOOLS.has(step.name ?? "") && !failed) {
    return { kind: "quiet", item: quietItem(step, cwd) };
  }

  const base = { stepId: step.id, running, failed };

  if (QUIET_TOOLS.has(step.name ?? "")) {
    const item = quietItem(step, cwd);
    return {
      kind: "card",
      card: {
        ...base,
        verb: quietVerbForCard(step.name),
        target: item.target,
        targetIsPath: step.name !== "grep_code",
        status: "failed",
        body: { type: "text", lines: errorLines(step.output), keep: "head" },
      },
    };
  }

  if ((step.name ?? "").startsWith(SERAPH_PREFIX)) {
    return { kind: "card", card: seraphCard(step, base, runningStatus) };
  }

  switch (step.name) {
    case "research_job":
    case "research_search":
    case "research_read":
    case "research_draft":
    case "research_verify":
      return {
        kind: "card",
        card: {
          ...base,
          verb: step.name.slice("research_".length),
          target: str(args.stage),
          targetIsPath: false,
          status: running ? runningStatus : failed ? "failed" : "ok",
          body: { type: "none" },
        },
      };
    case "edit_file": {
      const filePath = relativePath(str(args.filePath), cwd);
      if (running) {
        return { kind: "card", card: { ...base, verb: "edit", target: filePath, targetIsPath: true, status: runningStatus, body: { type: "none" } } };
      }
      if (failed) {
        return {
          kind: "card",
          card: { ...base, verb: "edit", target: filePath, targetIsPath: true, status: "failed", body: { type: "text", lines: errorLines(step.output), keep: "head" } },
        };
      }
      const { rows, added, removed } = parseUnifiedDiff(step.output ?? "");
      return {
        kind: "card",
        card: { ...base, verb: "edit", target: filePath, targetIsPath: true, status: "", added, removed, filePath: str(args.filePath), body: { type: "diff", rows, lang: langFor(filePath) } },
      };
    }

    case "write_file": {
      const filePath = relativePath(str(args.filePath), cwd);
      const content = str(args.content).replace(/\n$/, "");
      const lines = content ? content.split("\n").map(sanitizeOutputLine) : [];
      if (running || failed) {
        return {
          kind: "card",
          card: {
            ...base,
            verb: "write",
            target: filePath,
            targetIsPath: true,
            status: running ? runningStatus : "failed",
            body: failed ? { type: "text", lines: errorLines(step.output), keep: "head" } : { type: "none" },
          },
        };
      }
      return {
        kind: "card",
        card: { ...base, verb: "write", target: filePath, targetIsPath: true, status: plural(lines.length, "line"), added: lines.length, filePath: str(args.filePath), body: { type: "code", lines, lang: langFor(filePath) } },
      };
    }

    case "bash": {
      const command = cleanCommand(str(args.command), cwd);
      if (running) {
        return { kind: "card", card: { ...base, verb: "run", target: command, targetIsPath: false, status: runningStatus, body: { type: "none" } } };
      }
      const raw = step.output ?? "";
      const exitMatch = raw.match(/^Command exited with code (\d+)/m);
      const exitCode = exitMatch ? Number(exitMatch[1]) : failed ? undefined : 0;
      const lines = bashLines(raw);
      const duration = formatDuration(step.durationMs ?? 0);
      const exitLabel = exitCode === undefined ? "failed" : `exit ${exitCode}`;
      return {
        kind: "card",
        card: {
          ...base,
          failed: failed || (exitCode !== undefined && exitCode !== 0),
          verb: "run",
          target: command,
          targetIsPath: false,
          status: duration ? `${exitLabel} · ${duration}` : exitLabel,
          body: { type: "text", lines, keep: "tail" },
        },
      };
    }

    case "http_request": {
      const method = str(args.method).toUpperCase() || "GET";
      const status = httpStatus(step.output);
      return {
        kind: "card",
        card: {
          ...base,
          verb: "fetch",
          target: `${method} ${str(args.url)}`,
          targetIsPath: false,
          status: running ? runningStatus : failed ? "failed" : status,
          body: running ? { type: "none" } : { type: "text", lines: plainLines(step.output, failed), keep: "head" },
        },
      };
    }

    case "uplink_search": {
      return {
        kind: "card",
        card: {
          ...base,
          verb: "search",
          target: str(args.query),
          targetIsPath: false,
          status: running ? runningStatus : failed ? "failed" : "ok",
          body: running ? { type: "none" } : { type: "text", lines: plainLines(step.output, failed), keep: "head" },
        },
      };
    }

    case "uplink_browse": {
      const action = str(args.action) || "browse";
      const target = str(args.url) || (args.ref ? `[${args.ref}]` : "");
      return {
        kind: "card",
        card: {
          ...base,
          verb: action,
          target,
          targetIsPath: false,
          status: running ? runningStatus : failed ? "failed" : "ok",
          body: running ? { type: "none" } : { type: "text", lines: plainLines(step.output, failed), keep: "head" },
        },
      };
    }

    default: {
      const primary = str(args.filePath) || str(args.command) || str(args.url) || str(args.target) || str(args.path)
        || str(args.section) || str(args.mode) || str(args.action) || str(args.query);
      const securityTool = new Set(["arm_engagement", "field_guide", "security_recon", "security_state", "http_probe"])
        .has(step.name ?? "");
      return {
        kind: "card",
        card: {
          ...base,
          verb: step.name ?? "tool",
          target: primary ? (securityTool ? primary : relativePath(primary, cwd)) : "",
          targetIsPath: !securityTool && Boolean(str(args.filePath) || str(args.path)),
          status: running ? runningStatus : failed ? "failed" : "",
          body: running ? { type: "none" } : { type: "text", lines: plainLines(step.output, failed), keep: "head" },
        },
      };
    }
  }
}

const SERAPH_PREFIX = "mcp_seraph_";
const SERAPH_PREVIEW_LINES = 3;

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseSeraphOutput(output: string | undefined): Record<string, any> | undefined {
  if (!output) return undefined;
  const start = output.indexOf("{");
  if (start < 0) return undefined;
  try {
    const value = JSON.parse(output.slice(start));
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

function seraphIndexStats(raw: any): SeraphIndexStats | undefined {
  if (!raw || typeof raw !== "object" || typeof raw.commit !== "string") return undefined;
  return {
    commit: raw.commit,
    parsedFiles: num(raw.parsed_files),
    reusedChunks: num(raw.reused_chunks),
    totalChunks: num(raw.total_chunks),
    ms: typeof raw.ms === "number" ? raw.ms : undefined,
  };
}

export function shortSymbol(id: string): string {
  const at = id.lastIndexOf("::");
  return at >= 0 ? id.slice(at + 2) : id.split("/").pop() || id;
}

function seraphDeps(data: Record<string, any>): SeraphBody {
  const results: any[] = Array.isArray(data.results) ? data.results : [];
  const chains: SeraphDepChain[] = results.flatMap((r) =>
    (Array.isArray(r.chains) ? r.chains : []).map((c: any) => ({
      steps: (Array.isArray(c.edges) ? c.edges : []).map((e: any) => ({ kind: str(e.kind), symbol: str(e.dst) })),
    }))
  );
  const root = str(results[0]?.symbol) || str(data.query);
  return { type: "seraph", mode: "deps", hits: [], commits: [], deps: { root, direction: str(data.direction) || "out", chains } };
}

function seraphCompare(data: Record<string, any>): SeraphBody {
  const symbols: any[] = Array.isArray(data.symbols) ? data.symbols : [];
  const deps = data.dependencies && typeof data.dependencies === "object" ? data.dependencies : {};
  const commitList: any[] = Array.isArray(data.commits) ? data.commits : [];
  return {
    type: "seraph",
    mode: "compare",
    hits: [],
    commits: [str(data.from), str(data.to)].filter(Boolean),
    compare: {
      from: str(data.from),
      to: str(data.to),
      summary: Object.fromEntries(Object.entries(data.summary ?? {}).map(([k, v]) => [k, num(v)])),
      changes: symbols.map((c) => ({ change: str(c.change_type), symbol: str(c.symbol), path: str(c.path), line: num(c.start_line) })),
      depsAdded: Array.isArray(deps.added) ? deps.added.length : 0,
      depsRemoved: Array.isArray(deps.removed) ? deps.removed.length : 0,
      commitSubjects: commitList.map((c) => ({ sha: str(c.commit), subject: str(c.subject) })),
    },
  };
}

export function seraphBody(tool: string, output: string | undefined): SeraphBody | undefined {
  const data = parseSeraphOutput(output);
  if (!data) return undefined;
  if (tool === "get_working_tree_status") {
    const paths = Array.isArray(data.changed_paths) ? data.changed_paths.map(str).filter(Boolean) : [];
    return { type: "seraph", mode: "worktree", hits: [], commits: [], scope: "worktree", commit: str(data.base_commit), paths, summary: [...(Array.isArray(data.status) ? data.status.map(str).filter(Boolean) : []), str(data.snapshot), str(data.mode)].filter(Boolean), truncated: Boolean(data.truncated) };
  }
  if (tool === "get_repo_map") {
    const entries = str(data.map).split("\n").filter(Boolean).map((line: string) => {
      const split = line.indexOf(":");
      return { path: split >= 0 ? line.slice(0, split) : line, detail: split >= 0 ? line.slice(split + 1).trim() : "" };
    });
    return { type: "seraph", mode: "map", hits: [], commits: [], scope: str(data.scope), commit: str(data.resolved_commit), files: entries, subdirectories: Array.isArray(data.subdirectories) ? data.subdirectories.map(str).filter(Boolean) : [], totalFiles: num(data.total_files), truncated: Boolean(data.truncated) };
  }
  if (tool === "change_impact") {
    const fields: [string, string][] = [["definitions", "definition"], ["direct_dependents", "dependent"], ["related_tests", "test"], ["related_configs", "config"], ["related_docs", "doc"], ["public_surface_candidates", "public API"]];
    const files = fields.flatMap(([key, label]) => (Array.isArray(data[key]) ? data[key] : []).map((item: any) => ({ path: str(item.path), detail: `${label}${item.symbol ? ` · ${str(item.symbol)}` : ""}${Array.isArray(item.relationships) ? ` · ${item.relationships.map(str).join(", ")}` : ""}`, evidence: str(item.evidence) || undefined })).filter((item: SeraphFileEntry) => item.path));
    const unresolved = Array.isArray(data.unresolved_symbols) ? data.unresolved_symbols.map(str).filter(Boolean) : [];
    return { type: "seraph", mode: "impact", hits: [], commits: [], scope: str(data.scope), commit: str(data.resolved_version), files, paths: Array.isArray(data.changed_paths) ? data.changed_paths.map(str).filter(Boolean) : [], summary: unresolved.map((symbol: string) => `unresolved: ${symbol}`), coverageNote: str(data.coverage_note) };
  }
  if (tool === "prepare_change_context") {
    const impact = data.change_impact && typeof data.change_impact === "object" ? data.change_impact : {};
    const evidence = (Array.isArray(data.search_evidence) ? data.search_evidence : []).map((item: any) => ({ path: str(item.path), symbol: str(item.symbol), kind: str(item.kind), startLine: num(item.lines?.[0]), endLine: num(item.lines?.[1]), score: num(item.score) })).filter((item: SeraphContextEvidence) => item.path);
    const changed = Array.isArray(data.changed_paths) ? data.changed_paths.map(str).filter(Boolean) : [];
    const files = ["direct_dependents", "related_tests", "related_configs", "related_docs"].flatMap((key) => (Array.isArray(impact[key]) ? impact[key] : []).map((item: any) => ({ path: str(item.path), detail: key.replace("related_", "").replace("direct_dependents", "dependent"), evidence: str(item.evidence) || undefined })).filter((item: SeraphFileEntry) => item.path));
    return { type: "seraph", mode: "context", hits: [], commits: [], scope: str(data.scope), commit: str(data.base_commit), paths: changed, evidence, files, summary: [str(data.retrieval_mode), data.truncated ? "context truncated" : "context complete"].filter(Boolean), truncated: Boolean(data.truncated), coverageNote: str(data.evidence_note) };
  }
  if (tool === "find_dependencies") return seraphDeps(data);
  if (tool === "compare_versions") return seraphCompare(data);
  if (tool === "index_repository") {
    const index = seraphIndexStats(data);
    return index ? { type: "seraph", mode: "index", hits: [], index, commits: [index.commit] } : undefined;
  }
  if (!Array.isArray(data.results)) return undefined;
  const results: any[] = data.results;
  const top = Math.max(...results.map((r) => num(r.score)), 0);
  const viewMax: Record<string, number> = {};
  for (const r of results) {
    for (const [view, value] of Object.entries(r.retrieval_scores ?? {})) {
      viewMax[view] = Math.max(viewMax[view] ?? 0, num(value));
    }
  }
  const hits: SeraphHit[] = results.map((r) => {
    const views: Record<string, number> = {};
    for (const [view, value] of Object.entries(r.retrieval_scores ?? {})) {
      views[view] = viewMax[view] ? num(value) / viewMax[view] : 0;
    }
    const preview = str(r.text)
      .split("\n")
      .map(sanitizeOutputLine)
      .filter((line) => line.trim())
      .slice(0, SERAPH_PREVIEW_LINES);
    return {
      path: str(r.path),
      symbol: str(r.symbol),
      startLine: num(r.start_line),
      endLine: num(r.end_line),
      commit: str(r.commit),
      score: num(r.score),
      relevance: top > 0 ? num(r.score) / top : 0,
      lang: langFor(str(r.path)),
      preview,
      views,
      versions: Array.isArray(r.versions) ? r.versions.filter((v: unknown): v is string => typeof v === "string") : [],
    };
  });
  const commits = [...new Set(hits.flatMap((h) => [h.commit, ...h.versions]).filter(Boolean))];
  const mode = tool === "find_symbol" ? "symbol" : tool === "search_history" ? "history" : tool === "search_at_version" ? "version" : "search";
  return {
    type: "seraph",
    mode,
    hits,
    index: seraphIndexStats(data.index),
    searchMs: typeof data.search_ms === "number" ? data.search_ms : undefined,
    commits,
  };
}

function seraphCard(step: ThreadStep, base: { stepId: string; running: boolean; failed: boolean }, runningStatus: string): CardModel {
  const tool = (step.name ?? "").slice(SERAPH_PREFIX.length);
  const args = step.args ?? {};
  const query = str(args.query);
  const outputRepo = step.output?.match(/^\[Seraph repo: (.+)\]$/m)?.[1] ?? "";
  const repo = str(args.repo) || outputRepo;
  const repoName = repo ? path.basename(repo.replace(/\/$/, "")) : "";
  const version = str(args.version);
  const at = version && version !== "HEAD" ? ` @${version.slice(0, 10)}` : "";
  const target = tool === "index_repository"
    ? `index ${version || "HEAD"}`
    : tool === "prepare_change_context"
      ? `context ${str(args.task)}`
      : tool === "change_impact"
        ? `impact ${str((args.symbols as string[] | undefined)?.join(", ") || (args.paths as string[] | undefined)?.join(", ") || "worktree")}`
        : tool === "get_repo_map"
          ? `map ${str(args.path_prefix) || "repository"}${at}`
          : tool === "get_working_tree_status"
            ? "working tree"
    : tool === "find_symbol"
      ? `symbol ${str(args.name)}${at}`
      : tool === "find_dependencies"
        ? `deps ${str(args.symbol)} · ${str(args.direction) || "out"}${at}`
        : tool === "compare_versions"
          ? `compare ${str(args.from_version)} → ${str(args.to_version)}`
          : `"${query}"${version ? ` @${version.slice(0, 10)}` : tool === "search_history" ? " · all versions" : ""}`;
  const card = { ...base, verb: "seraph", target: repoName ? `${target} · ${repoName}` : target, targetIsPath: false };
  if (base.running) return { ...card, status: runningStatus, body: { type: "none" } };
  const body = base.failed ? undefined : seraphBody(tool, step.output);
  if (!body) {
    return { ...card, status: base.failed ? "failed" : "", body: { type: "text", lines: plainLines(step.output, base.failed), keep: "head" } };
  }
  const timing = body.mode === "index" ? body.index?.ms : body.searchMs;
  const timeLabel = timing === undefined ? "" : timing < 1000 ? `${Math.max(1, Math.round(timing))}ms` : `${(timing / 1000).toFixed(1)}s`;
  const count = body.mode === "index"
    ? plural(body.index?.totalChunks ?? 0, "chunk")
    : body.mode === "symbol"
      ? plural(body.hits.length, "definition")
      : body.mode === "deps"
        ? plural(body.deps?.chains.length ?? 0, "path")
        : body.mode === "compare"
          ? plural(Object.values(body.compare?.summary ?? {}).reduce((a, b) => a + b, 0), "symbol") + " changed"
          : body.mode === "map" ? `${body.files?.length ?? 0} / ${body.totalFiles ?? body.files?.length ?? 0} files`
            : body.mode === "impact" ? plural(body.files?.length ?? 0, "affected item")
              : body.mode === "context" ? plural(body.evidence?.length ?? 0, "evidence hit")
                : body.mode === "worktree" ? plural(body.paths?.length ?? 0, "changed file")
                  : plural(body.hits.length, "hit");
  return { ...card, status: [count, timeLabel].filter(Boolean).join(" · "), body };
}

function httpStatus(output: string | undefined): string {
  const match = output?.match(/\b(?:HTTP\/[\d.]+\s+|status:?\s*)(\d{3})\b/i);
  return match ? match[1] : "";
}
