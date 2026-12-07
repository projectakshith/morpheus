import { createHash, randomBytes } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, basename, join } from "node:path";

export const DEFAULT_MAX_EVIDENCE_SOURCES = 100;
export const DEFAULT_MAX_CAPTURE_BYTES = 256_000;
export const DEFAULT_MAX_RUN_EVIDENCE_BYTES = 2_000_000;
export const MAX_EVIDENCE_METADATA_LENGTH = 2_048;

export interface EvidenceCaptureInput {
  requestedUrl: string;
  finalUrl: string;
  retrievedAt: string | Date;
  title: string;
  mimeType: string;
  extractionMethod: string;
  content: string;
}

export interface EvidenceSource {
  readonly id: string;
  readonly runId: string;
  readonly requestedUrl: string;
  readonly finalUrl: string;
  readonly retrievedAt: string;
  readonly title: string;
  readonly mimeType: string;
  readonly extractionMethod: string;
  readonly contentHash: string;
  readonly content: string;
  readonly contentBytes: number;
}

export interface EvidenceSpan {
  readonly id: string;
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface EvidenceStoreLimits {
  maxSources?: number;
  maxCaptureBytes?: number;
  maxRunBytes?: number;
}

/** Stable on-disk contract. Increment schemaVersion when its shape changes. */
export interface RunEvidenceSnapshotV1 {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly limits: Required<EvidenceStoreLimits>;
  readonly sources: readonly EvidenceSource[];
}

/** In-memory evidence namespace for a single research run. Captures are immutable. */
export class RunEvidenceStore {
  readonly runId: string;
  private readonly sources = new Map<string, EvidenceSource>();
  private readonly limits: Required<EvidenceStoreLimits>;
  private totalBytes = 0;

  constructor(runId: string, limits: EvidenceStoreLimits = {}) {
    this.runId = requireBoundedText(runId, "runId", 256);
    this.limits = {
      maxSources: limits.maxSources ?? DEFAULT_MAX_EVIDENCE_SOURCES,
      maxCaptureBytes: limits.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES,
      maxRunBytes: limits.maxRunBytes ?? DEFAULT_MAX_RUN_EVIDENCE_BYTES,
    };
    for (const [name, value] of Object.entries(this.limits)) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new RangeError(`${name} must be a positive safe integer`);
      }
    }
  }

  /** Return a detached, versioned snapshot suitable for durable storage/export. */
  snapshot(): RunEvidenceSnapshotV1 {
    return Object.freeze({
      schemaVersion: 1,
      runId: this.runId,
      limits: Object.freeze({ ...this.limits }),
      sources: Object.freeze(this.listSources().map((source) => Object.freeze({ ...source }))),
    });
  }

  /** Atomically replace the snapshot file after writing a complete temporary file. */
  async save(path: string): Promise<void> {
    if (typeof path !== "string" || path.length === 0) throw new TypeError("path must be a non-empty string");
    const destination = join(dirname(path), `.${basename(path)}.${process.pid}.${randomSuffix()}.tmp`);
    try {
      await writeFile(destination, `${JSON.stringify(this.snapshot())}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await rename(destination, path);
    } catch (error) {
      await unlink(destination).catch(() => undefined);
      throw error;
    }
  }

  /** Load and validate a snapshot. Supplied limits can further constrain its contents. */
  static async load(path: string, limits?: EvidenceStoreLimits): Promise<RunEvidenceStore> {
    const raw = await readFile(path, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new TypeError("evidence snapshot is not valid JSON");
    }
    if (!isRecord(parsed) || parsed.schemaVersion !== 1) {
      throw new TypeError("unsupported evidence snapshot schema version");
    }
    if (!isRecord(parsed.limits) || !Array.isArray(parsed.sources)) {
      throw new TypeError("invalid evidence snapshot shape");
    }
    const persistedLimits = parsed.limits as EvidenceStoreLimits;
    for (const name of ["maxSources", "maxCaptureBytes", "maxRunBytes"] as const) {
      if (!Number.isSafeInteger(persistedLimits[name]) || (persistedLimits[name] ?? 0) <= 0) {
        throw new TypeError(`invalid evidence snapshot limit: ${name}`);
      }
    }
    const store = new RunEvidenceStore(requireBoundedText(parsed.runId, "runId", 256), {
      maxSources: limits?.maxSources ?? persistedLimits.maxSources,
      maxCaptureBytes: limits?.maxCaptureBytes ?? persistedLimits.maxCaptureBytes,
      maxRunBytes: limits?.maxRunBytes ?? persistedLimits.maxRunBytes,
    });
    for (const value of parsed.sources) {
      if (!isRecord(value)) throw new TypeError("invalid evidence source in snapshot");
      const source = store.addCapture({
        requestedUrl: requireString(value.requestedUrl, "requestedUrl"),
        finalUrl: requireString(value.finalUrl, "finalUrl"),
        retrievedAt: requireString(value.retrievedAt, "retrievedAt"),
        title: requireString(value.title, "title"),
        mimeType: requireString(value.mimeType, "mimeType"),
        extractionMethod: requireString(value.extractionMethod, "extractionMethod"),
        content: requireString(value.content, "content", true),
      });
      if (value.runId !== store.runId || value.id !== source.id || value.contentHash !== source.contentHash || value.contentBytes !== source.contentBytes) {
        throw new TypeError("evidence source integrity check failed");
      }
    }
    return store;
  }

  addCapture(input: EvidenceCaptureInput): EvidenceSource {
    const requestedUrl = requireHttpUrl(input.requestedUrl, "requestedUrl");
    const finalUrl = requireHttpUrl(input.finalUrl, "finalUrl");
    const retrievedAt = input.retrievedAt instanceof Date
      ? input.retrievedAt.toISOString()
      : requireBoundedText(input.retrievedAt, "retrievedAt", 64);
    if (!Number.isFinite(Date.parse(retrievedAt))) throw new TypeError("retrievedAt must be a valid date");
    const title = requireBoundedText(input.title, "title", MAX_EVIDENCE_METADATA_LENGTH);
    const mimeType = requireBoundedText(input.mimeType, "mimeType", 256);
    const extractionMethod = requireBoundedText(input.extractionMethod, "extractionMethod", 128);
    if (typeof input.content !== "string") throw new TypeError("content must be a string");

    const contentBytes = Buffer.byteLength(input.content, "utf8");
    if (contentBytes > this.limits.maxCaptureBytes) {
      throw new RangeError(`capture exceeds maxCaptureBytes (${this.limits.maxCaptureBytes})`);
    }
    const contentHash = sha256(input.content);
    const id = `src_${sha256(JSON.stringify([
      this.runId, requestedUrl, finalUrl, retrievedAt, title, mimeType, extractionMethod, contentHash,
    ])).slice(0, 40)}`;

    const existing = this.sources.get(id);
    if (existing) return existing;
    if (this.sources.size >= this.limits.maxSources) throw new RangeError("run evidence source limit reached");
    if (this.totalBytes + contentBytes > this.limits.maxRunBytes) {
      throw new RangeError(`run evidence exceeds maxRunBytes (${this.limits.maxRunBytes})`);
    }

    const source = Object.freeze({
      id, runId: this.runId, requestedUrl, finalUrl, retrievedAt, title, mimeType,
      extractionMethod, contentHash, content: input.content, contentBytes,
    });
    this.sources.set(id, source);
    this.totalBytes += contentBytes;
    return source;
  }

  getSource(id: string): EvidenceSource | undefined {
    return this.sources.get(id);
  }

  listSources(): readonly EvidenceSource[] {
    return Object.freeze([...this.sources.values()]);
  }

  getSpan(sourceId: string, start: number, end: number): EvidenceSpan {
    const source = this.sources.get(sourceId);
    if (!source) throw new Error(`unknown evidence source: ${sourceId}`);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > source.content.length) {
      throw new RangeError("span offsets must identify a non-empty range within the source content");
    }
    const text = source.content.slice(start, end);
    return Object.freeze({
      id: `span_${sha256(`${sourceId}:${start}:${end}:${sha256(text)}`).slice(0, 40)}`,
      sourceId, start, end, text,
    });
  }

  validateSpan(span: Pick<EvidenceSpan, "sourceId" | "start" | "end" | "text">): boolean {
    const source = this.sources.get(span.sourceId);
    if (!source || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end)) return false;
    if (span.start < 0 || span.end <= span.start || span.end > source.content.length) return false;
    return source.content.slice(span.start, span.end) === span.text;
  }

  get sourceCount(): number {
    return this.sources.size;
  }

  get storedBytes(): number {
    return this.totalBytes;
  }
}

function requireBoundedText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new TypeError(`${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

function requireHttpUrl(value: unknown, name: string): string {
  const raw = requireBoundedText(value, name, MAX_EVIDENCE_METADATA_LENGTH);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError(`${name} must be an absolute HTTP(S) URL`);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new TypeError(`${name} must be an HTTP(S) URL without embedded credentials`);
  }
  return url.href;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, name: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) throw new TypeError(`${name} must be a string`);
  return value;
}

function randomSuffix(): string {
  return randomBytes(8).toString("hex");
}
