/**
 * Pure Node.js ZIP-bomb & OOXML structure inspector (zero external dependencies).
 * Must run BEFORE passing any .xlsx Buffer to exceljs/read-excel-file.
 */

export interface ZipEntrySummary {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
}

export interface XlsxGuardLimits {
  maxEntries: number;
  maxTotalUncompressedBytes: number;
  maxCompressionRatio: number;
}

export const DEFAULT_XLSX_LIMITS: XlsxGuardLimits = {
  maxEntries: 100,
  maxTotalUncompressedBytes: 50 * 1024 * 1024, // 50 MB
  maxCompressionRatio: 50,
};

const NESTED_ARCHIVE_EXTS = [".zip", ".tar", ".gz", ".tgz", ".bz2", ".7z", ".rar", ".xlsx", ".xlsm"];

export function inspectZipEntries(buf: Buffer): ZipEntrySummary[] {
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
    throw new Error("INVALID_XLSX_STRUCTURE: File does not start with a valid ZIP header (PK\\x03\\x04).");
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from tail
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("INVALID_XLSX_STRUCTURE: ZIP end-of-central-directory record not found.");
  }

  const cdEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries: ZipEntrySummary[] = [];
  let pos = cdOffset;

  for (let i = 0; i < cdEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("INVALID_XLSX_STRUCTURE: Corrupted ZIP central directory entry.");
    }
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > buf.length) {
      throw new Error("INVALID_XLSX_STRUCTURE: Truncated ZIP entry filename.");
    }
    const name = buf.subarray(nameStart, nameEnd).toString("utf8");
    entries.push({ name, compressedSize, uncompressedSize });
    pos = nameEnd + extraLen + commentLen;
  }
  return entries;
}

export function validateXlsxStructure(
  buf: Buffer,
  limits: XlsxGuardLimits = DEFAULT_XLSX_LIMITS,
): ZipEntrySummary[] {
  const entries = inspectZipEntries(buf);

  if (entries.length > limits.maxEntries) {
    throw new Error(`ZIP_BOMB_SUSPECTED: Archive has ${entries.length} entries (max ${limits.maxEntries}).`);
  }

  let totalUncompressed = 0;
  let totalCompressed = 0;
  for (const e of entries) {
    if (e.name.includes("..")) {
      throw new Error(`INVALID_XLSX_STRUCTURE: Path traversal entry '${e.name}' rejected.`);
    }
    const lower = e.name.toLowerCase();
    if (NESTED_ARCHIVE_EXTS.some((ext) => lower.endsWith(ext))) {
      throw new Error(`ZIP_BOMB_SUSPECTED: Nested archive entry '${e.name}' rejected.`);
    }
    totalUncompressed += e.uncompressedSize;
    totalCompressed += e.compressedSize;
  }

  if (totalUncompressed > limits.maxTotalUncompressedBytes) {
    throw new Error(
      `ZIP_BOMB_SUSPECTED: Uncompressed size ${totalUncompressed} bytes exceeds limit ${limits.maxTotalUncompressedBytes}.`,
    );
  }
  if (totalCompressed > 0 && totalUncompressed / totalCompressed > limits.maxCompressionRatio) {
    throw new Error(
      `ZIP_BOMB_SUSPECTED: Compression ratio ${(totalUncompressed / totalCompressed).toFixed(1)}:1 exceeds limit ${limits.maxCompressionRatio}:1.`,
    );
  }

  const names = new Set(entries.map((e) => e.name));
  if (!names.has("[Content_Types].xml")) {
    throw new Error("INVALID_XLSX_STRUCTURE: Missing required [Content_Types].xml.");
  }
  if (!names.has("xl/workbook.xml")) {
    throw new Error("INVALID_XLSX_STRUCTURE: Missing required xl/workbook.xml.");
  }
  const hasSheet = entries.some((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name));
  if (!hasSheet) {
    throw new Error("INVALID_XLSX_STRUCTURE: No worksheet XML found under xl/worksheets/.");
  }

  return entries;
}
