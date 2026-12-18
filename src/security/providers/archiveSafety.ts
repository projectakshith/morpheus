/**
 * Central-directory inspection for ZIP-family containers (APK, AAB, APKS,
 * XAPK, JAR, AAR). Runs before any extractor or decompiler touches the file,
 * so a hostile archive cannot traverse the workspace, expand without bound, or
 * smuggle a symlink past the analysis pipeline.
 *
 * This reads metadata only. It never extracts, never executes, and never
 * writes.
 */

export const EOCD_SIGNATURE = 0x06054b50;
export const CENTRAL_SIGNATURE = 0x02014b50;
export const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const EOCD_MIN_SIZE = 22;
const EOCD_MAX_COMMENT = 0xffff;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;
const FLAG_ENCRYPTED = 0x0001;

export interface ArchiveLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxEntryUncompressedBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxEntries: 200_000,
  maxTotalUncompressedBytes: 4 * 1024 * 1024 * 1024,
  maxEntryUncompressedBytes: 512 * 1024 * 1024,
  maxCompressionRatio: 200,
};

export type ArchiveViolationCode =
  | "NOT_A_ZIP"
  | "TRUNCATED_CENTRAL_DIRECTORY"
  | "ZIP64_UNSUPPORTED"
  | "TOO_MANY_ENTRIES"
  | "TOTAL_SIZE_EXCEEDED"
  | "ENTRY_SIZE_EXCEEDED"
  | "COMPRESSION_RATIO_EXCEEDED"
  | "PATH_TRAVERSAL"
  | "ABSOLUTE_PATH"
  | "SYMLINK_ENTRY"
  | "ENCRYPTED_ENTRY"
  | "DUPLICATE_ENTRY"
  | "EMPTY_ARCHIVE";

export interface ArchiveViolation {
  code: ArchiveViolationCode;
  detail: string;
  entry?: string;
}

export interface ArchiveEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  crc32: number;
  isDirectory: boolean;
  isSymlink: boolean;
  isEncrypted: boolean;
}

export interface ArchiveInspection {
  schemaVersion: 1;
  readable: boolean;
  entryCount: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  maxEntryUncompressedBytes: number;
  maxCompressionRatio: number;
  entries: ArchiveEntry[];
  violations: ArchiveViolation[];
  /** Extension inventory used to classify the package without extraction. */
  extensions: Record<string, number>;
}

function isUnsafeName(name: string): boolean {
  if (!name || name.includes("\0")) return true;
  if (name.startsWith("/") || name.startsWith("\\")) return true;
  if (/^[A-Za-z]:[\\/]/.test(name)) return true;
  const segments = name.split(/[\\/]+/);
  return segments.includes("..");
}

function unixMode(externalAttributes: number): number {
  return (externalAttributes >>> 16) & 0xffff;
}

/**
 * Parses the central directory of a ZIP-family archive held in memory.
 * Returns every violation rather than the first, so one report fixes all of
 * them.
 */
export function inspectZipArchive(data: Buffer, limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS): ArchiveInspection {
  const violations: ArchiveViolation[] = [];
  const entries: ArchiveEntry[] = [];
  const extensions: Record<string, number> = {};
  const empty: ArchiveInspection = {
    schemaVersion: 1,
    readable: false,
    entryCount: 0,
    totalUncompressedBytes: 0,
    totalCompressedBytes: 0,
    maxEntryUncompressedBytes: 0,
    maxCompressionRatio: 0,
    entries,
    violations,
    extensions,
  };

  if (data.length < EOCD_MIN_SIZE) {
    violations.push({ code: "NOT_A_ZIP", detail: `file is ${data.length} bytes; a ZIP needs at least ${EOCD_MIN_SIZE}` });
    return empty;
  }

  const searchFloor = Math.max(0, data.length - EOCD_MIN_SIZE - EOCD_MAX_COMMENT);
  let eocd = -1;
  for (let offset = data.length - EOCD_MIN_SIZE; offset >= searchFloor; offset -= 1) {
    if (data.readUInt32LE(offset) === EOCD_SIGNATURE) { eocd = offset; break; }
  }
  if (eocd < 0) {
    violations.push({ code: "NOT_A_ZIP", detail: "no end-of-central-directory record found" });
    return empty;
  }

  // ZIP64 archives relocate the real directory; refuse rather than guess.
  for (let offset = eocd - 20; offset >= 0 && offset >= eocd - 64; offset -= 1) {
    if (data.readUInt32LE(offset) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
      violations.push({ code: "ZIP64_UNSUPPORTED", detail: "ZIP64 archives are not inspected; split or re-pack the package first" });
      return empty;
    }
  }

  const entryCountRaw = data.readUInt16LE(eocd + 10);
  const directorySize = data.readUInt32LE(eocd + 12);
  const directoryOffset = data.readUInt32LE(eocd + 16);
  if (entryCountRaw === 0xffff || directoryOffset === 0xffffffff) {
    violations.push({ code: "ZIP64_UNSUPPORTED", detail: "archive declares ZIP64 entry counts or offsets" });
    return empty;
  }
  if (directoryOffset + directorySize > data.length) {
    violations.push({ code: "TRUNCATED_CENTRAL_DIRECTORY", detail: "central directory extends past end of file" });
    return empty;
  }
  if (entryCountRaw === 0) {
    violations.push({ code: "EMPTY_ARCHIVE", detail: "archive contains no entries" });
    return empty;
  }
  if (entryCountRaw > limits.maxEntries) {
    violations.push({ code: "TOO_MANY_ENTRIES", detail: `${entryCountRaw} entries exceeds the ${limits.maxEntries} limit` });
  }

  let totalUncompressed = 0;
  let totalCompressed = 0;
  let maxEntry = 0;
  let maxRatio = 0;
  const seenNames = new Set<string>();
  let cursor = directoryOffset;

  for (let index = 0; index < entryCountRaw; index += 1) {
    if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      violations.push({
        code: "TRUNCATED_CENTRAL_DIRECTORY",
        detail: `central directory entry ${index} is missing or corrupt`,
      });
      break;
    }
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const crc32 = data.readUInt32LE(cursor + 16);
    const compressedSize = data.readUInt32LE(cursor + 20);
    const uncompressedSize = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const externalAttributes = data.readUInt32LE(cursor + 38);
    if (cursor + 46 + nameLength > data.length) {
      violations.push({ code: "TRUNCATED_CENTRAL_DIRECTORY", detail: `central directory entry ${index} name overruns the file` });
      break;
    }
    const name = data.toString("utf8", cursor + 46, cursor + 46 + nameLength);
    cursor += 46 + nameLength + extraLength + commentLength;

    const isDirectory = name.endsWith("/");
    const mode = unixMode(externalAttributes);
    const isSymlink = (mode & S_IFMT) === S_IFLNK;
    const isEncrypted = (flags & FLAG_ENCRYPTED) !== 0;

    entries.push({ name, method, compressedSize, uncompressedSize, crc32, isDirectory, isSymlink, isEncrypted });
    totalUncompressed += uncompressedSize;
    totalCompressed += compressedSize;
    maxEntry = Math.max(maxEntry, uncompressedSize);
    if (compressedSize > 0) maxRatio = Math.max(maxRatio, uncompressedSize / compressedSize);

    const extension = isDirectory ? "" : (name.split(".").pop() ?? "").toLowerCase();
    if (extension) extensions[extension] = (extensions[extension] ?? 0) + 1;

    if (seenNames.has(name)) {
      violations.push({ code: "DUPLICATE_ENTRY", detail: "entry name appears more than once", entry: name });
    } else {
      seenNames.add(name);
    }
    if (!isDirectory && isUnsafeName(name)) {
      violations.push({
        code: /^[A-Za-z]:[\\/]/.test(name) || name.startsWith("/") || name.startsWith("\\") ? "ABSOLUTE_PATH" : "PATH_TRAVERSAL",
        detail: "entry path escapes the extraction root",
        entry: name,
      });
    }
    if (isSymlink) {
      violations.push({ code: "SYMLINK_ENTRY", detail: "archive contains a symbolic link entry", entry: name });
    }
    if (isEncrypted) {
      violations.push({ code: "ENCRYPTED_ENTRY", detail: "archive entry is encrypted", entry: name });
    }
    if (uncompressedSize > limits.maxEntryUncompressedBytes) {
      violations.push({
        code: "ENTRY_SIZE_EXCEEDED",
        detail: `entry expands to ${uncompressedSize} bytes, over the ${limits.maxEntryUncompressedBytes} limit`,
        entry: name,
      });
    }
    const ratio = compressedSize > 0 ? uncompressedSize / compressedSize : (uncompressedSize > 0 ? Infinity : 1);
    if (ratio > limits.maxCompressionRatio) {
      violations.push({
        code: "COMPRESSION_RATIO_EXCEEDED",
        detail: `entry compression ratio ${Number.isFinite(ratio) ? ratio.toFixed(1) : "infinite"} exceeds ${limits.maxCompressionRatio}`,
        entry: name,
      });
    }
  }

  if (totalUncompressed > limits.maxTotalUncompressedBytes) {
    violations.push({
      code: "TOTAL_SIZE_EXCEEDED",
      detail: `archive expands to ${totalUncompressed} bytes, over the ${limits.maxTotalUncompressedBytes} limit`,
    });
  }

  return {
    schemaVersion: 1,
    readable: violations.every(item => item.code !== "NOT_A_ZIP" && item.code !== "TRUNCATED_CENTRAL_DIRECTORY" && item.code !== "ZIP64_UNSUPPORTED"),
    entryCount: entries.length,
    totalUncompressedBytes: totalUncompressed,
    totalCompressedBytes: totalCompressed,
    maxEntryUncompressedBytes: maxEntry,
    maxCompressionRatio: maxRatio,
    entries,
    violations,
    extensions: Object.fromEntries(Object.entries(extensions).sort(([left], [right]) => left.localeCompare(right))),
  };
}

/** Classifies the package family from the entry inventory. */
export function classifyArchive(inspection: ArchiveInspection): { format: string; android: boolean; notes: string[] } {
  const names = new Set(inspection.entries.map(entry => entry.name));
  const notes: string[] = [];
  const android = names.has("AndroidManifest.xml") || inspection.entries.some(entry => /^classes\d*\.dex$/.test(entry.name));
  let format = "zip";
  if (names.has("BundleConfig.pb")) format = "aab";
  else if (android) format = "apk";
  else if (inspection.entries.some(entry => entry.name.endsWith(".apk"))) format = "apks-or-xapk";
  else if (inspection.entries.some(entry => /^META-INF\/MANIFEST\.MF$/i.test(entry.name))) format = "jar-or-aar";
  if (format === "apk" && names.has("AndroidManifest.xml")) {
    // Binary AXML vs plain XML distinguishes a compiled APK from a decoded tree.
    notes.push("manifest presence recorded; binary AXML is confirmed by the decoder");
  }
  const dexCount = inspection.entries.filter(entry => /^classes\d*\.dex$/.test(entry.name)).length;
  if (dexCount > 1) notes.push(`multidex package: ${dexCount} dex files`);
  const abis = [...new Set(inspection.entries
    .filter(entry => entry.name.startsWith("lib/"))
    .map(entry => entry.name.split("/")[1])
    .filter(Boolean))].sort();
  if (abis.length) notes.push(`native ABIs: ${abis.join(", ")}`);
  else notes.push("no native libraries present");
  return { format, android, notes };
}
