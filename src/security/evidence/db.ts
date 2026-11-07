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

  public close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

export function defaultEvidenceDbPath(cwd?: string): string {
  return cwd
    ? path.join(cwd, ".morpheus", "evidence", "evidence.sqlite")
    : path.join(os.homedir(), ".morpheus", "engagements", "evidence.sqlite");
}
