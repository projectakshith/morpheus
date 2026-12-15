import path from "node:path";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";

export interface EvidenceRecord {
  id?: number;
  engagementId: string;
  kind: "http" | "recon" | "finding" | "loot" | "command";
  target: string;
  command?: string;
  status?: string;
  evidenceText: string;
  artifactPath?: string;
  artifactHash?: string;
  timestamp?: number;
}

export class SQLiteEvidenceStore {
  private db: DatabaseSync | null = null;

  constructor(private readonly dbPath: string) {}

  public async init(): Promise<void> {
    await fs.mkdir(path.dirname(this.dbPath), { recursive: true });
    this.initializeDatabase();
    await fs.chmod(this.dbPath, 0o600);
  }

  public initSync(): void {
    fsSync.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.initializeDatabase();
    fsSync.chmodSync(this.dbPath, 0o600);
  }

  private initializeDatabase(): void {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engagement_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        command TEXT,
        status TEXT,
        evidence_text TEXT NOT NULL,
        artifact_path TEXT,
        artifact_hash TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_evidence_engagement ON evidence(engagement_id);
      CREATE INDEX IF NOT EXISTS idx_evidence_kind ON evidence(kind);
      CREATE TABLE IF NOT EXISTS facts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engagement_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        subject TEXT NOT NULL,
        text TEXT NOT NULL,
        source TEXT,
        evidence_ref TEXT,
        timestamp INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_facts_engagement ON facts(engagement_id);
      CREATE TABLE IF NOT EXISTS intents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engagement_id TEXT NOT NULL,
        asset TEXT NOT NULL,
        method TEXT,
        path TEXT,
        hypothesis TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        worker TEXT,
        evidence_refs TEXT NOT NULL DEFAULT '[]',
        conclusion TEXT,
        external_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        concluded_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_intents_engagement ON intents(engagement_id, status);
      CREATE TABLE IF NOT EXISTS coverage_ledger (
        engagement_id TEXT NOT NULL,
        surface TEXT NOT NULL,
        risk_class TEXT NOT NULL,
        status TEXT NOT NULL,
        provenance TEXT NOT NULL,
        detail TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (engagement_id, surface, risk_class)
      );
    `);
    // Migration for databases created before external_ref existed: add the
    // column in place so case->intent sync works on old evidence files too.
    const intentColumns = this.db.prepare(`PRAGMA table_info(intents)`).all() as unknown as Array<{ name: string }>;
    if (!intentColumns.some(column => column.name === "external_ref")) {
      this.db.exec(`ALTER TABLE intents ADD COLUMN external_ref TEXT`);
    }
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_intents_external_ref
      ON intents(engagement_id, external_ref) WHERE external_ref IS NOT NULL;
    `);
  }

  public add(record: EvidenceRecord): number {
    if (!this.db) throw new Error("Evidence database not initialized. Call init() first.");
    const stmt = this.db.prepare(`
      INSERT INTO evidence (
        engagement_id, kind, target, command, status,
        evidence_text, artifact_path, artifact_hash, timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const ts = record.timestamp ?? Date.now();
    const result = stmt.run(
      record.engagementId,
      record.kind,
      record.target,
      record.command ?? null,
      record.status ?? null,
      record.evidenceText,
      record.artifactPath ?? null,
      record.artifactHash ?? null,
      ts
    );
    return Number(result.lastInsertRowid);
  }

  public getByEngagement(engagementId: string, limit: number = 50): EvidenceRecord[] {
    if (!this.db) throw new Error("Evidence database not initialized. Call init() first.");
    const stmt = this.db.prepare(`
      SELECT id, engagement_id as engagementId, kind, target, command, status,
             evidence_text as evidenceText, artifact_path as artifactPath,
             artifact_hash as artifactHash, timestamp
      FROM evidence
      WHERE engagement_id = ?
      ORDER BY id DESC
      LIMIT ?
    `);
    return stmt.all(engagementId, limit) as unknown as EvidenceRecord[];
  }

  public countByEngagement(engagementId: string): number {
    if (!this.db) throw new Error("Evidence database not initialized. Call init() first.");
    const stmt = this.db.prepare(`
      SELECT COUNT(*) as total FROM evidence WHERE engagement_id = ?
    `);
    const row = stmt.get(engagementId) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  private requireDb(): DatabaseSync {
    if (!this.db) throw new Error("Evidence database not initialized. Call init() first.");
    return this.db;
  }

  /** Appends an immutable fact. State changes are new facts, never edits. */
  public addFact(record: FactRecord): number {
    const result = this.requireDb().prepare(`
      INSERT INTO facts (engagement_id, kind, subject, text, source, evidence_ref, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.engagementId, record.kind, record.subject, record.text,
      record.source ?? null, record.evidenceRef ?? null, record.timestamp ?? Date.now(),
    );
    return Number(result.lastInsertRowid);
  }

  public listFacts(engagementId: string, limit: number = 100): FactRecord[] {
    const rows = this.requireDb().prepare(`
      SELECT id, engagement_id AS engagementId, kind, subject, text, source, evidence_ref AS evidenceRef, timestamp
      FROM facts WHERE engagement_id = ? ORDER BY id ASC LIMIT ?
    `).all(engagementId, limit) as unknown as FactRecord[];
    return rows;
  }

  public createIntent(record: {
    engagementId: string;
    asset: string;
    method?: string;
    path?: string;
    hypothesis: string;
    worker?: string;
    evidenceRefs?: string[];
    externalRef?: string;
  }): number {
    const now = Date.now();
    const result = this.requireDb().prepare(`
      INSERT INTO intents (engagement_id, asset, method, path, hypothesis, status, worker, evidence_refs, external_ref, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.engagementId, record.asset, record.method ?? null, record.path ?? null,
      record.hypothesis, record.worker ? "claimed" : "open", record.worker ?? null,
      JSON.stringify(record.evidenceRefs ?? []), record.externalRef ?? null, now, now,
    );
    return Number(result.lastInsertRowid);
  }

  /** Finds the intent synced from a caller-owned key, if one was recorded. */
  public findIntentByExternalRef(engagementId: string, externalRef: string): IntentRecord | undefined {
    const row = this.requireDb().prepare(`
      SELECT id FROM intents WHERE engagement_id = ? AND external_ref = ?
    `).get(engagementId, externalRef) as unknown as { id: number } | undefined;
    return row ? this.intentRow(Number(row.id)) : undefined;
  }

  private intentRow(id: number): IntentRecord | undefined {
    const row = this.requireDb().prepare(`
      SELECT id, engagement_id AS engagementId, asset, method, path, hypothesis, status, worker,
             evidence_refs AS evidenceRefsRaw, conclusion, external_ref AS externalRef, created_at AS createdAt, updated_at AS updatedAt, concluded_at AS concludedAt
      FROM intents WHERE id = ?
    `).get(id) as unknown as (Record<string, unknown> & { status: string }) | undefined;
    if (!row) return undefined;
    return {
      id: Number(row.id),
      engagementId: String(row.engagementId),
      asset: String(row.asset),
      method: typeof row.method === "string" ? row.method : undefined,
      path: typeof row.path === "string" ? row.path : undefined,
      hypothesis: String(row.hypothesis),
      status: (INTENT_STATUSES.includes(row.status as IntentStatus) ? row.status : "open") as IntentStatus,
      worker: typeof row.worker === "string" ? row.worker : undefined,
      evidenceRefs: parseEvidenceRefs(row.evidenceRefsRaw),
      conclusion: typeof row.conclusion === "string" ? row.conclusion : undefined,
      externalRef: typeof row.externalRef === "string" ? row.externalRef : undefined,
      createdAt: Number(row.createdAt),
      updatedAt: Number(row.updatedAt),
      concludedAt: typeof row.concludedAt === "number" ? row.concludedAt : undefined,
    };
  }

  public getIntent(id: number): IntentRecord | undefined {
    return this.intentRow(id);
  }

  public claimIntent(id: number, worker: string): void {
    const current = this.intentRow(id);
    if (!current) throw new Error(`Unknown intent id: ${id}.`);
    if (current.status !== "open") throw new Error(`Intent ${id} is ${current.status}; only open intents can be claimed.`);
    this.requireDb().prepare(`UPDATE intents SET status = 'claimed', worker = ?, updated_at = ? WHERE id = ?`)
      .run(worker, Date.now(), id);
  }

  /** Concludes an intent with its evidence. Concluded intents are immutable. */
  public concludeIntent(id: number, conclusion: string, evidenceRefs: string[] = []): void {
    const current = this.intentRow(id);
    if (!current) throw new Error(`Unknown intent id: ${id}.`);
    if (current.status === "concluded" || current.status === "abandoned") {
      throw new Error(`Intent ${id} is already ${current.status} and immutable.`);
    }
    const now = Date.now();
    this.requireDb().prepare(`
      UPDATE intents SET status = 'concluded', conclusion = ?, evidence_refs = ?, updated_at = ?, concluded_at = ? WHERE id = ?
    `).run(conclusion, JSON.stringify(evidenceRefs), now, now, id);
  }

  public abandonIntent(id: number): void {
    const current = this.intentRow(id);
    if (!current) throw new Error(`Unknown intent id: ${id}.`);
    if (current.status === "concluded" || current.status === "abandoned") {
      throw new Error(`Intent ${id} is already ${current.status} and immutable.`);
    }
    this.requireDb().prepare(`UPDATE intents SET status = 'abandoned', updated_at = ? WHERE id = ?`)
      .run(Date.now(), id);
  }

  public listIntents(engagementId: string, status?: IntentStatus): IntentRecord[] {
    const rows = this.requireDb().prepare(`
      SELECT id FROM intents WHERE engagement_id = ? ${status ? "AND status = ?" : ""} ORDER BY id ASC
    `).all(...(status ? [engagementId, status] : [engagementId])) as unknown as Array<{ id: number }>;
    return rows.map(row => this.intentRow(Number(row.id))).filter((row): row is IntentRecord => row !== undefined);
  }

  /** Inserts or updates one (surface × risk class) coverage cell. */
  public upsertCoverage(row: {
    engagementId: string;
    surface: string;
    riskClass: string;
    status: CoverageStatus;
    provenance: CoverageProvenance;
    detail?: string;
  }): void {
    if (!COVERAGE_STATUSES.includes(row.status)) throw new Error(`Unknown coverage status: ${row.status}.`);
    if (row.provenance !== "machine" && row.provenance !== "reported") {
      throw new Error(`Unknown coverage provenance: ${row.provenance}.`);
    }
    this.requireDb().prepare(`
      INSERT INTO coverage_ledger (engagement_id, surface, risk_class, status, provenance, detail, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(engagement_id, surface, risk_class) DO UPDATE SET
        status = excluded.status, provenance = excluded.provenance,
        detail = excluded.detail, updated_at = excluded.updated_at
    `).run(row.engagementId, row.surface, row.riskClass, row.status, row.provenance, row.detail ?? null, Date.now());
  }

  public listCoverage(engagementId: string): CoverageRow[] {
    const rows = this.requireDb().prepare(`
      SELECT engagement_id AS engagementId, surface, risk_class AS riskClass, status, provenance, detail, updated_at AS updatedAt
      FROM coverage_ledger WHERE engagement_id = ? ORDER BY surface ASC, risk_class ASC
    `).all(engagementId) as unknown as Array<Record<string, unknown>>;
    return rows.map(row => ({
      engagementId: String(row.engagementId),
      surface: String(row.surface),
      riskClass: String(row.riskClass),
      status: (COVERAGE_STATUSES.includes(row.status as CoverageStatus) ? row.status : "unexamined") as CoverageStatus,
      provenance: (row.provenance === "machine" ? "machine" : "reported") as CoverageProvenance,
      detail: typeof row.detail === "string" ? row.detail : undefined,
      updatedAt: Number(row.updatedAt),
    }));
  }

  /** Unexamined work: every gap/unexamined cell the planner should claim next. */
  public coverageFrontier(engagementId: string): CoverageRow[] {
    return this.listCoverage(engagementId).filter(row => row.status === "gap" || row.status === "unexamined");
  }

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

export interface FactRecord {
  id?: number;
  engagementId: string;
  kind: string;
  subject: string;
  text: string;
  source?: string;
  evidenceRef?: string;
  timestamp?: number;
}

export type IntentStatus = "open" | "claimed" | "concluded" | "abandoned";

export interface IntentRecord {
  id?: number;
  engagementId: string;
  asset: string;
  method?: string;
  path?: string;
  hypothesis: string;
  status: IntentStatus;
  worker?: string;
  evidenceRefs: string[];
  conclusion?: string;
  /** Caller-owned stable key (e.g. `case:CASE-1`) for idempotent sync. */
  externalRef?: string;
  createdAt: number;
  updatedAt: number;
  concludedAt?: number;
}

export type CoverageStatus = "covered" | "attempted" | "gap" | "unexamined";
export type CoverageProvenance = "machine" | "reported";

export interface CoverageRow {
  engagementId: string;
  surface: string;
  riskClass: string;
  status: CoverageStatus;
  provenance: CoverageProvenance;
  detail?: string;
  updatedAt: number;
}

const INTENT_STATUSES: readonly IntentStatus[] = ["open", "claimed", "concluded", "abandoned"];
const COVERAGE_STATUSES: readonly CoverageStatus[] = ["covered", "attempted", "gap", "unexamined"];

function parseEvidenceRefs(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function defaultEvidenceDbPath(cwd?: string): string {
  return cwd
    ? path.join(cwd, ".morpheus", "evidence", "evidence.sqlite")
    : path.join(os.homedir(), ".morpheus", "engagements", "evidence.sqlite");
}
