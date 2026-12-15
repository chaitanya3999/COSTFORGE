/**
 * Live PostgreSQL regression tests for Step 1 import guards:
 *   1. Back-to-back runs (end == start is NOT an overlap)
 *   2. Overlapping runs within one CSV file (OVERLAPPING_RUN)
 *   3. Overlap with already-committed batch (OVERLAPPING_RUN)
 *   4. Overnight run (22:00-02:00 on Shift C)
 *   5. Capacity exactly at limit vs 1 minute over (EXCEEDS_SHIFT_CAPACITY)
 *   6. Voided batch frees its interval for clean re-upload
 *   7. CSV with null bytes rejected (400 INVALID_FILE_SIGNATURE)
 *   8. /correct leaves OLD batch active if replacement fails validation
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";
import { hashPassword } from "../src/auth/security.ts";
import { app } from "../src/server.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";
const HDR =
  "production_date,shift_code,machine_code,part_code,setup_code,run_start,run_end,productive_minutes,setup_changeover_minutes,total_produced_qty,accepted_qty,rejected_qty,rework_qty,rejection_reason,operator_note\n";

describe("Step 1 — Live PostgreSQL Import Guard Regression Tests", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let adminPool: Pool;
  const companyId = crypto.randomUUID();
  const email = `impreg-${companyId.slice(0, 8)}@test.local`;
  const password = "ImpRegPassword!1";
  let token = "";

  before(async () => {
    adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const pwHash = await hashPassword(password);
    await adminPool.query(
      "INSERT INTO companies (id, code, legal_name) VALUES ($1,$2,'Import Reg Tenant')",
      [companyId, `IRG-${companyId.slice(0, 6)}`],
    );
    await adminPool.query(
      `INSERT INTO company_settings (
         company_id, price_tax_treatment, default_price_uom, productive_time_mode,
         quality_cost_treatment, rework_treatment, downtime_allocation_method,
         other_downtime_policy, unallocated_downtime_policy, rounding_mode,
         currency_decimal_places, unit_cost_decimal_places, qty_reconciliation_mode,
         import_commit_mode, backdated_recalc_mode, include_material_cost,
         include_tooling_cost, external_llm_enabled, alert_thresholds_json,
         pilot_validators_json, confirmation_status_json
       ) VALUES (
         $1, 'exclusive_of_gst', 'pcs', 'require_verified_else_estimated',
         'accepted_only_no_scrap_credit', 'exclude_from_accepted', 'proportional_productive_minutes',
         'track_separately_exclude_from_allocation', 'show_separately_as_unallocated_loss', 'ROUND_HALF_UP',
         2, 2, 'strict_error',
         'partial_valid_only', 'mark_stale_and_prompt', false,
         false, false, '{}'::jsonb,
         '{}'::jsonb, '{}'::jsonb
       )`,
      [companyId],
    );
    await adminPool.query(
      `INSERT INTO users (id, company_id, email, name, password_hash, role_id, is_active)
       VALUES (gen_random_uuid(), $1, $2, 'Reg Admin', $3, (SELECT id FROM roles WHERE code = 'company_admin' LIMIT 1), true)`,
      [companyId, email, pwHash],
    );
    const wc = crypto.randomUUID();
    const m1 = crypto.randomUUID();
    const cust = crypto.randomUUID();
    const part = crypto.randomUUID();
    const ro = crypto.randomUUID();
    await adminPool.query("INSERT INTO work_centres (id,company_id,code,name) VALUES ($1,$2,'CNC','CNC')", [wc, companyId]);
    await adminPool.query(
      "INSERT INTO machines (id,company_id,work_centre_id,code,name,status,active_from) VALUES ($1,$2,$3,'CNC-01','CNC 1','active','2026-01-01')",
      [m1, companyId, wc],
    );
    await adminPool.query(
      "INSERT INTO shifts (id,company_id,code,name,start_time,end_time,break_minutes,nominal_minutes) VALUES (gen_random_uuid(),$1,'A','Shift A','06:00','14:00',0,480),(gen_random_uuid(),$1,'C','Shift C','22:00','06:00',0,480)",
      [companyId],
    );
    await adminPool.query("INSERT INTO customers (id,company_id,code,name) VALUES ($1,$2,'C1','Cust')", [cust, companyId]);
    await adminPool.query("INSERT INTO parts (id,company_id,customer_id,code,name,unit_of_measure) VALUES ($1,$2,$3,'P-1','Part','pcs')", [part, companyId, cust]);
    await adminPool.query(
      "INSERT INTO routing_operations (id,company_id,part_id,work_centre_id,sequence,setup_code,setup_name,revision,effective_from) VALUES ($1,$2,$3,$4,1,'S1','Setup 1',1,'2026-01-01')",
      [ro, companyId, part, wc],
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200);
    token = ((await res.json()) as { access_token: string }).access_token;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    await adminPool.query("DELETE FROM production_entries WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM downtime_entries WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM import_row_errors WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM import_batches WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM routing_operations WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM parts WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM customers WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM machines WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM shifts WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM work_centres WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM users WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM company_settings WHERE company_id = $1", [companyId]);
    await adminPool.query("DELETE FROM companies WHERE id = $1", [companyId]);
    await adminPool.end();
  });

  async function postCsv(endpoint: string, csv: string | Uint8Array, name = "test.csv") {
    const form = new FormData();
    const bytes = typeof csv === "string" ? Buffer.from(csv, "utf8") : Buffer.from(csv);
    form.append("file", new Blob([bytes], { type: "text/csv" }), name);
    return fetch(`${baseUrl}${endpoint}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
  }

  it("allows back-to-back runs (end == start is NOT an overlap)", async () => {
    const csv =
      HDR +
      "2026-12-01,A,CNC-01,P-1,S1,06:00,08:00,100,0,10,10,0,0,,\n" +
      "2026-12-01,A,CNC-01,P-1,S1,08:00,10:00,100,0,10,10,0,0,,\n";
    const res = await postCsv("/api/v1/imports/production/commit", csv);
    assert.equal(res.status, 201);
    const body = (await res.json()) as { valid_rows: number; error_rows: number };
    assert.equal(body.valid_rows, 2);
    assert.equal(body.error_rows, 0);
  });

  it("rejects overlapping runs within one file and against a committed batch", async () => {
    const intra =
      HDR +
      "2026-12-02,A,CNC-01,P-1,S1,06:00,08:00,100,0,10,10,0,0,,\n" +
      "2026-12-02,A,CNC-01,P-1,S1,07:30,09:00,80,0,10,10,0,0,,\n";
    const r1 = await postCsv("/api/v1/imports/production/preview", intra);
    const b1 = (await r1.json()) as { errors: { code: string }[] };
    assert.ok(b1.errors.some((e) => e.code === "OVERLAPPING_RUN"));

    const cross = HDR + "2026-12-01,A,CNC-01,P-1,S1,07:00,09:00,100,0,10,10,0,0,,\n";
    const r2 = await postCsv("/api/v1/imports/production/preview", cross);
    const b2 = (await r2.json()) as { errors: { code: string }[] };
    assert.ok(b2.errors.some((e) => e.code === "OVERLAPPING_RUN"));
  });

  it("accepts overnight run and enforces exact shift capacity vs 1 second over", async () => {
    const overnight = HDR + "2026-12-03,C,CNC-01,P-1,S1,22:00,02:00,200,0,10,10,0,0,,\n";
    const r1 = await postCsv("/api/v1/imports/production/commit", overnight);
    assert.equal(r1.status, 201);
    const b1 = (await r1.json()) as { valid_rows: number; error_rows: number };
    assert.equal(b1.valid_rows, 1);

    const exactCap = HDR + "2026-12-04,A,CNC-01,P-1,S1,06:00,14:00,450,0,10,10,0,0,,\n";
    const r2 = await postCsv("/api/v1/imports/production/preview", exactCap);
    const b2 = (await r2.json()) as { valid_rows: number; error_rows: number };
    assert.equal(b2.valid_rows, 1);
    assert.equal(b2.error_rows, 0);

    const overCap = HDR + "2026-12-04,A,CNC-01,P-1,S1,06:00:00,14:00:01,450,0,10,10,0,0,,\n";
    const r3 = await postCsv("/api/v1/imports/production/preview", overCap);
    const b3 = (await r3.json()) as { errors: { code: string }[] };
    assert.ok(b3.errors.some((e) => e.code === "EXCEEDS_SHIFT_CAPACITY"));
  });

  it("voided batch frees its interval for clean re-upload", async () => {
    const csv = HDR + "2026-12-05,A,CNC-01,P-1,S1,06:00,08:00,100,0,10,10,0,0,,\n";
    const c1 = await postCsv("/api/v1/imports/production/commit", csv);
    const b1 = (await c1.json()) as { id: string };
    const v = await fetch(`${baseUrl}/api/v1/imports/${b1.id}/void`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Re-upload test" }),
    });
    assert.equal(v.status, 200);
    const c2 = await postCsv("/api/v1/imports/production/commit", csv);
    assert.equal(c2.status, 201);
    const b2 = (await c2.json()) as { valid_rows: number; error_rows: number };
    assert.equal(b2.valid_rows, 1);
    assert.equal(b2.error_rows, 0);
  });

  it("rejects CSV containing null bytes with 400 INVALID_FILE_SIGNATURE", async () => {
    const bad = Buffer.concat([Buffer.from(HDR, "utf8"), Buffer.from([0x00, 0x41])]);
    const res = await postCsv("/api/v1/imports/production/preview", bad);
    assert.equal(res.status, 400);
    const body = (await res.json()) as { detail: string };
    assert.ok(body.detail.includes("INVALID_FILE_SIGNATURE"));
  });

  it("/correct leaves OLD batch active if replacement file fails validation", async () => {
    const orig = HDR + "2026-12-06,A,CNC-01,P-1,S1,06:00,08:00,100,0,10,10,0,0,,\n";
    const c1 = await postCsv("/api/v1/imports/production/commit", orig);
    const b1 = (await c1.json()) as { id: string; status: string };
    assert.equal(b1.status, "committed");

    const badReplace = HDR + "2026-12-06,A,BAD_MACHINE,P-1,S1,06:00,08:00,100,0,10,10,0,0,,\n";
    const corr = await postCsv(`/api/v1/imports/${b1.id}/correct`, badReplace);
    assert.equal(corr.status, 201);
    const cb = (await corr.json()) as { status: string; valid_rows: number; error_rows: number };
    assert.equal(cb.status, "failed");
    assert.equal(cb.valid_rows, 0);

    const check = await adminPool.query<{ status: string }>(
      "SELECT status FROM import_batches WHERE id = $1",
      [b1.id],
    );
    assert.equal(check.rows[0]?.status, "committed");
  });
});
