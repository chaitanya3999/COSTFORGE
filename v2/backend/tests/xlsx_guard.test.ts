import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateXlsxStructure } from "../src/imports/xlsx_guard.ts";

/** Builds a minimal synthetic ZIP buffer (central directory + EOCD) for guard unit tests. */
function buildSyntheticZip(
  entries: { name: string; compressedSize: number; uncompressedSize: number }[],
): Buffer {
  const localHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, ...new Array(26).fill(0)]);
  const cdChunks: Buffer[] = [];
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt32LE(e.compressedSize, 20);
    cd.writeUInt32LE(e.uncompressedSize, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    nameBuf.copy(cd, 46);
    cdChunks.push(cd);
  }
  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(localHeader.length, 16);
  return Buffer.concat([localHeader, cdBuf, eocd]);
}

describe("Step 2 — Pure ZIP-Bomb & OOXML Structure Guard", () => {
  it("rejects a renamed non-xlsx file (missing ZIP signature)", () => {
    assert.throws(
      () => validateXlsxStructure(Buffer.from("not an excel file", "utf8")),
      /INVALID_XLSX_STRUCTURE/,
    );
  });

  it("rejects a crafted zip bomb (compression ratio > 50:1 and nested archive)", () => {
    const highRatio = buildSyntheticZip([
      { name: "[Content_Types].xml", compressedSize: 100, uncompressedSize: 100_000 },
      { name: "xl/workbook.xml", compressedSize: 100, uncompressedSize: 200 },
      { name: "xl/worksheets/sheet1.xml", compressedSize: 100, uncompressedSize: 200 },
    ]);
    assert.throws(() => validateXlsxStructure(highRatio), /ZIP_BOMB_SUSPECTED/);

    const nested = buildSyntheticZip([
      { name: "[Content_Types].xml", compressedSize: 100, uncompressedSize: 200 },
      { name: "xl/workbook.xml", compressedSize: 100, uncompressedSize: 200 },
      { name: "xl/worksheets/sheet1.xml", compressedSize: 100, uncompressedSize: 200 },
      { name: "xl/media/payload.zip", compressedSize: 100, uncompressedSize: 200 },
    ]);
    assert.throws(() => validateXlsxStructure(nested), /ZIP_BOMB_SUSPECTED/);
  });

  it("rejects ZIP missing required OOXML entries", () => {
    const incomplete = buildSyntheticZip([
      { name: "hello.txt", compressedSize: 10, uncompressedSize: 20 },
    ]);
    assert.throws(() => validateXlsxStructure(incomplete), /INVALID_XLSX_STRUCTURE/);
  });

  it("accepts a structurally valid OOXML archive", () => {
    const ok = buildSyntheticZip([
      { name: "[Content_Types].xml", compressedSize: 200, uncompressedSize: 500 },
      { name: "xl/workbook.xml", compressedSize: 150, uncompressedSize: 400 },
      { name: "xl/worksheets/sheet1.xml", compressedSize: 300, uncompressedSize: 900 },
    ]);
    const res = validateXlsxStructure(ok);
    assert.equal(res.length, 3);
  });
});
