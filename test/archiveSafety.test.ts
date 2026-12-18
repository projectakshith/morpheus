import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  classifyArchive,
  inspectZipArchive,
  DEFAULT_ARCHIVE_LIMITS,
  type ArchiveLimits,
} from "../src/security/providers/archiveSafety";

interface FixtureEntry {
  name: string;
  body?: string;
  /** Unix mode bits placed in the external-attributes field. */
  mode?: number;
  compressedSizeOverride?: number;
  uncompressedSizeOverride?: number;
  encrypted?: boolean;
}

/** Builds a real ZIP buffer so the inspector is exercised against the format. */
function buildZip(entries: FixtureEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const raw = Buffer.from(entry.body ?? "", "utf8");
    const compressed = deflateRawSync(raw);
    const name = Buffer.from(entry.name, "utf8");
    const storedCompressed = entry.compressedSizeOverride ?? compressed.length;
    const storedUncompressed = entry.uncompressedSizeOverride ?? raw.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(entry.encrypted ? 1 : 0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(storedCompressed, 18);
    localHeader.writeUInt32LE(storedUncompressed, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    locals.push(localHeader, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.encrypted ? 1 : 0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(storedCompressed, 20);
    central.writeUInt32LE(storedUncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(((entry.mode === undefined ? 0o100644 : entry.mode) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += localHeader.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, eocd]);
}

test("a well-formed APK inventory is readable and classified", () => {
  const apk = buildZip([
    { name: "AndroidManifest.xml", body: "<manifest/>" },
    { name: "classes.dex", body: "dex\n035\0" },
    { name: "classes2.dex", body: "dex\n035\0" },
    { name: "lib/arm64-v8a/libnative.so", body: "\x7fELF" },
    { name: "res/layout/main.xml", body: "<layout/>" },
    { name: "META-INF/CERT.RSA", body: "sig" },
  ]);
  const inspection = inspectZipArchive(apk);
  assert.equal(inspection.readable, true);
  assert.deepEqual(inspection.violations, []);
  assert.equal(inspection.entryCount, 6);
  assert.equal(inspection.extensions.dex, 2);
  assert.equal(inspection.extensions.so, 1);

  const classification = classifyArchive(inspection);
  assert.equal(classification.format, "apk");
  assert.equal(classification.android, true);
  assert.ok(classification.notes.some(note => /multidex/.test(note)));
  assert.ok(classification.notes.some(note => /arm64-v8a/.test(note)));
});

test("aab and jar containers are distinguished from apk", () => {
  const aab = inspectZipArchive(buildZip([
    { name: "BundleConfig.pb", body: "pb" },
    { name: "base/manifest/AndroidManifest.xml", body: "<manifest/>" },
  ]));
  assert.equal(classifyArchive(aab).format, "aab");

  const jar = inspectZipArchive(buildZip([
    { name: "META-INF/MANIFEST.MF", body: "Manifest-Version: 1.0\n" },
    { name: "com/example/Main.class", body: "\xca\xfe\xba\xbe" },
  ]));
  assert.equal(classifyArchive(jar).format, "jar-or-aar");
});

test("path traversal and absolute paths are rejected before extraction", () => {
  const traversal = inspectZipArchive(buildZip([
    { name: "AndroidManifest.xml", body: "<manifest/>" },
    { name: "../../../../home/user/.ssh/authorized_keys", body: "ssh-rsa AAAA" },
    { name: "/etc/cron.d/payload", body: "* * * * * root sh" },
    { name: "C:\\Windows\\System32\\evil.dll", body: "MZ" },
  ]));
  const codes = traversal.violations.map(item => item.code);
  assert.ok(codes.includes("PATH_TRAVERSAL"));
  assert.ok(codes.includes("ABSOLUTE_PATH"));
  assert.equal(traversal.violations.filter(item => item.code === "ABSOLUTE_PATH").length, 2);
});

test("symlink and encrypted entries are surfaced, not silently extracted", () => {
  const inspection = inspectZipArchive(buildZip([
    { name: "AndroidManifest.xml", body: "<manifest/>" },
    { name: "link", body: "/etc/passwd", mode: 0o120777 },
    { name: "secret.bin", body: "ciphertext", encrypted: true },
  ]));
  const codes = inspection.violations.map(item => item.code);
  assert.ok(codes.includes("SYMLINK_ENTRY"));
  assert.ok(codes.includes("ENCRYPTED_ENTRY"));
  assert.equal(inspection.entries.find(entry => entry.name === "link")?.isSymlink, true);
});

test("zip bombs are rejected by ratio, per-entry, and total limits", () => {
  const bomb = buildZip([
    { name: "AndroidManifest.xml", body: "<manifest/>" },
    { name: "assets/padding.bin", body: "x", compressedSizeOverride: 10, uncompressedSizeOverride: 900_000_000 },
  ]);
  const codes = bomb && inspectZipArchive(bomb).violations.map(item => item.code);
  assert.ok(codes.includes("ENTRY_SIZE_EXCEEDED"));
  assert.ok(codes.includes("COMPRESSION_RATIO_EXCEEDED"));

  const ratio = inspectZipArchive(buildZip([{ name: "a.bin", body: "A".repeat(1_000) }]));
  assert.equal(ratio.violations.some(item => item.code === "COMPRESSION_RATIO_EXCEEDED"), false);

  const highRatio = inspectZipArchive(buildZip([{ name: "b.bin", body: "A".repeat(10_000) }]));
  assert.ok(highRatio.violations.some(item => item.code === "COMPRESSION_RATIO_EXCEEDED"));

  const tight: ArchiveLimits = { ...DEFAULT_ARCHIVE_LIMITS, maxTotalUncompressedBytes: 4 };
  const total = inspectZipArchive(buildZip([
    { name: "a", body: "aaaa" },
    { name: "b", body: "bbbb" },
  ]), tight);
  assert.ok(total.violations.some(item => item.code === "TOTAL_SIZE_EXCEEDED"));
});

test("entry-count ceilings and duplicate names are reported", () => {
  const many = inspectZipArchive(buildZip([
    { name: "a", body: "1" }, { name: "b", body: "2" }, { name: "c", body: "3" },
  ]), { ...DEFAULT_ARCHIVE_LIMITS, maxEntries: 2 });
  assert.ok(many.violations.some(item => item.code === "TOO_MANY_ENTRIES"));

  const duplicates = inspectZipArchive(buildZip([
    { name: "AndroidManifest.xml", body: "<a/>" },
    { name: "AndroidManifest.xml", body: "<b/>" },
  ]));
  assert.ok(duplicates.violations.some(item => item.code === "DUPLICATE_ENTRY"));
});

test("non-ZIP, truncated, and empty inputs fail closed", () => {
  for (const payload of [
    Buffer.from("this is not a zip archive at all"),
    Buffer.alloc(4),
    Buffer.from("PK\x03\x04truncated"),
  ]) {
    const inspection = inspectZipArchive(payload);
    assert.equal(inspection.readable, false);
    assert.ok(inspection.violations.length > 0);
    assert.equal(inspection.entries.length, 0);
  }

  const truncatedDirectory = buildZip([{ name: "a", body: "1" }]).subarray(0, 60);
  const truncated = inspectZipArchive(truncatedDirectory);
  assert.equal(truncated.readable, false);
});

test("inspection is metadata-only and never mutates the input", () => {
  const apk = buildZip([{ name: "classes.dex", body: "dex\n035\0" }]);
  const before = Buffer.from(apk);
  inspectZipArchive(apk);
  assert.deepEqual(apk, before);
});
