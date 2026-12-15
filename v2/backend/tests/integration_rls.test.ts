import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";

import { Pool } from "pg";

const ENABLED = process.env.RUN_PG_TESTS === "1";

const SOFT_DELETE_MASTERS = [
  "work_centres",
  "machines",
  "customers",
  "parts",
  "routing_operations",
  "shifts",
  "users",
];

// Tables with nullable company_id handled explicitly outside tenant RLS sweep
const NON_RLS_COMPANY_ID_TABLES = new Set(["users", "audit_logs"]);

describe("Gate 1 & Gate 5 — Live PostgreSQL RLS Sweep, Grants & Migration Proof", { skip: !ENABLED }, () => {
  it("verifies costforge_app and costforge_platform are non-superuser and non-BYPASSRLS", async () => {
    const adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    try {
      const res = await adminPool.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
        "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('costforge_app', 'costforge_platform') ORDER BY rolname",
      );
      assert.equal(res.rowCount, 2, "Expected both costforge_app and costforge_platform roles");
      for (const row of res.rows) {
        assert.equal(row.rolsuper, false, `${row.rolname} must NOT be superuser`);
        assert.equal(row.rolbypassrls, false, `${row.rolname} must NOT have BYPASSRLS`);
      }
    } finally {
      await adminPool.end();
    }
  });

  it("Item C: sweeps EVERY table with company_id and asserts RLS + FORCE + policy + zero rows without GUC", async () => {
    const adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const appPool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const cols = await adminPool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'public' AND column_name = 'company_id'
         ORDER BY table_name`,
      );
      assert.ok(cols.rows.length >= 18, "Expected full CostForge tenant schema");

      for (const { table_name: tbl } of cols.rows) {
        if (NON_RLS_COMPANY_ID_TABLES.has(tbl)) continue;

        const flags = await adminPool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
          `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = $1`,
          [tbl],
        );
        assert.equal(flags.rows[0]?.relrowsecurity, true, `${tbl}: RLS must be ENABLED`);
        assert.equal(flags.rows[0]?.relforcerowsecurity, true, `${tbl}: FORCE RLS must be ENABLED`);

        const policies = await adminPool.query<{ count: string }>(
          `SELECT COUNT(*) AS count FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`,
          [tbl],
        );
        assert.ok(Number(policies.rows[0]?.count ?? 0) >= 1, `${tbl}: must have at least 1 RLS policy`);

        // Without tenant GUC set, costforge_app MUST see zero rows
        const client = await appPool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT set_config('app.current_company_id', '', true)");
          const rows = await client.query(`SELECT 1 FROM ${tbl} LIMIT 1`);
          assert.equal(rows.rowCount, 0, `${tbl}: must return 0 rows without app.current_company_id`);
          await client.query("ROLLBACK");
        } finally {
          client.release();
        }
      }
    } finally {
      await adminPool.end();
      await appPool.end();
    }
  });

  it("Item D: asserts least-privilege grants for costforge_app (no DDL, no DELETE on masters, append-only audit)", async () => {
    const adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    try {
      const ddl = await adminPool.query<{ can_create: boolean }>(
        "SELECT has_schema_privilege('costforge_app', 'public', 'CREATE') AS can_create",
      );
      assert.equal(ddl.rows[0]?.can_create, false, "costforge_app must NOT have CREATE on schema public");

      for (const tbl of SOFT_DELETE_MASTERS) {
        const g = await adminPool.query<{ can_del: boolean; can_trunc: boolean }>(
          `SELECT has_table_privilege('costforge_app', $1, 'DELETE') AS can_del,
                  has_table_privilege('costforge_app', $1, 'TRUNCATE') AS can_trunc`,
          [tbl],
        );
        assert.equal(g.rows[0]?.can_del, false, `costforge_app must NOT have DELETE on ${tbl}`);
        assert.equal(g.rows[0]?.can_trunc, false, `costforge_app must NOT have TRUNCATE on ${tbl}`);
      }

      const aud = await adminPool.query<{ s: boolean; i: boolean; u: boolean; d: boolean; t: boolean }>(
        `SELECT has_table_privilege('costforge_app', 'audit_logs', 'SELECT') AS s,
                has_table_privilege('costforge_app', 'audit_logs', 'INSERT') AS i,
                has_table_privilege('costforge_app', 'audit_logs', 'UPDATE') AS u,
                has_table_privilege('costforge_app', 'audit_logs', 'DELETE') AS d,
                has_table_privilege('costforge_app', 'audit_logs', 'TRUNCATE') AS t`,
      );
      assert.equal(aud.rows[0]?.s, true);
      assert.equal(aud.rows[0]?.i, true);
      assert.equal(aud.rows[0]?.u, false, "audit_logs UPDATE must be revoked");
      assert.equal(aud.rows[0]?.d, false, "audit_logs DELETE must be revoked");
      assert.equal(aud.rows[0]?.t, false, "audit_logs TRUNCATE must be revoked");
    } finally {
      await adminPool.end();
    }
  });

  it("proves tenant A cannot read or write tenant B across work_centres as costforge_app", async () => {
    const adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const appPool = new Pool({ connectionString: process.env.DATABASE_URL });
    const coA = crypto.randomUUID();
    const coB = crypto.randomUUID();
    const wcA = crypto.randomUUID();
    const wcB = crypto.randomUUID();

    try {
      await adminPool.query(
        `INSERT INTO companies (id, code, legal_name) VALUES ($1, $2, 'Tenant A'), ($3, $4, 'Tenant B')`,
        [coA, `TA-${coA.slice(0, 8)}`, coB, `TB-${coB.slice(0, 8)}`],
      );
      await adminPool.query(
        `INSERT INTO work_centres (id, company_id, code, name) VALUES ($1, $2, 'CNC', 'A CNC'), ($3, $4, 'CNC', 'B CNC')`,
        [wcA, coA, wcB, coB],
      );

      const client = await appPool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_company_id', $1, true)", [coA]);

        const readA = await client.query<{ company_id: string }>("SELECT company_id FROM work_centres");
        assert.ok(readA.rows.length > 0);
        assert.ok(readA.rows.every((r) => r.company_id === coA));

        await assert.rejects(() =>
          client.query("INSERT INTO work_centres (id, company_id, code, name) VALUES ($1, $2, 'BAD', 'Spoof')", [
            crypto.randomUUID(),
            coB,
          ]),
        );

        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    } finally {
      await adminPool.query("DELETE FROM work_centres WHERE company_id IN ($1, $2)", [coA, coB]);
      await adminPool.query("DELETE FROM companies WHERE id IN ($1, $2)", [coA, coB]);
      await adminPool.end();
      await appPool.end();
    }
  });

  it("Gate 5: failing migration transaction leaves NO partial table and NO schema_migrations row", async () => {
    const adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const client = await adminPool.connect();
    try {
      await client.query("BEGIN");
      let failed = false;
      try {
        await client.query("CREATE TABLE migration_rollback_probe (id UUID PRIMARY KEY)");
        await client.query(
          "INSERT INTO schema_migrations (name, checksum) VALUES ('999_intentional_fail.sql', 'deadbeef')",
        );
        // Intentional failure mid-migration
        await client.query("SELECT 1 / 0");
        await client.query("COMMIT");
      } catch {
        failed = true;
        await client.query("ROLLBACK");
      }
      assert.equal(failed, true, "Expected intentional SQL failure");

      const tbl = await client.query(
        "SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'migration_rollback_probe'",
      );
      assert.equal(tbl.rowCount, 0, "Partial table must NOT exist after rollback");

      const mig = await client.query(
        "SELECT 1 FROM schema_migrations WHERE name = '999_intentional_fail.sql'",
      );
      assert.equal(mig.rowCount, 0, "schema_migrations row must NOT exist after rollback");
    } finally {
      client.release();
      await adminPool.end();
    }
  });
});
