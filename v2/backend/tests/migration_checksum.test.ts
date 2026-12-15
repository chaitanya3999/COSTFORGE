import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateRebaselineArgs, verifyMigrationChecksum } from "../src/migrate.ts";

describe("Gate 5 — Migration Checksum Drift Protection", () => {
  it("passes when applied migration content matches stored SHA-256 checksum", () => {
    const sql = "CREATE TABLE example (id UUID PRIMARY KEY);";
    // Compute via mismatch check against real hash
    let captured = "";
    try {
      verifyMigrationChecksum("001_test.sql", "wrong", sql);
    } catch (err) {
      captured = (err as Error).message;
    }
    const match = /disk=([0-9a-f]{64})/.exec(captured);
    assert.ok(match);
    assert.doesNotThrow(() => verifyMigrationChecksum("001_test.sql", match[1]!, sql));
  });

  it("FAILS loudly when an applied migration file is edited after apply", () => {
    const originalSql = "CREATE TABLE example (id UUID PRIMARY KEY);";
    let originalHash = "";
    try {
      verifyMigrationChecksum("001_test.sql", "none", originalSql);
    } catch (err) {
      originalHash = /disk=([0-9a-f]{64})/.exec((err as Error).message)![1]!;
    }
    const editedSql = "CREATE TABLE example (id UUID PRIMARY KEY, extra TEXT);";
    assert.throws(
      () => verifyMigrationChecksum("001_test.sql", originalHash, editedSql),
      /MIGRATION CHECKSUM DRIFT/,
    );
  });

  it("FAILS loudly on legacy placeholder checksums (no silent bypass)", () => {
    assert.throws(
      () => verifyMigrationChecksum("001_schema_and_security.sql", "legacy", "SELECT 1;"),
      /MIGRATION CHECKSUM DRIFT/,
    );
  });

  it("refuses --rebaseline in production, without confirm flag, or without named migration", () => {
    assert.throws(
      () =>
        validateRebaselineArgs(
          { rebaseline: true, confirmRebaseline: true, migrations: ["001_schema_and_security.sql"] },
          "production",
        ),
      /strictly forbidden when NODE_ENV=production/,
    );
    assert.throws(
      () =>
        validateRebaselineArgs(
          { rebaseline: true, confirmRebaseline: false, migrations: ["001_schema_and_security.sql"] },
          "development",
        ),
      /--confirm-rebaseline/,
    );
    assert.throws(
      () => validateRebaselineArgs({ rebaseline: true, confirmRebaseline: true, migrations: [] }, "development"),
      /--migration/,
    );
    assert.doesNotThrow(() =>
      validateRebaselineArgs(
        { rebaseline: true, confirmRebaseline: true, migrations: ["001_schema_and_security.sql"] },
        "development",
      ),
    );
  });
});
