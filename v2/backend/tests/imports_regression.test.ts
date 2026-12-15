/**
 * Step 1 — Live PostgreSQL regression tests for import guards (using live_fixtures).
 */

import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";
import { app } from "../src/server.ts";
import {
  apiPost,
  cleanupTestTenant,
  createTestTenant,
  createTestUser,
  loginTestUser,
} from "./helpers/live_fixtures.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";
const HDR =
  "production_date,shift_code,machine_code,part_code,setup_code,run_start,run_end,productive_minutes,setup_changeover_minutes,total_produced_qty,accepted_qty,rejected_qty,rework_qty,rejection_reason,operator_note\n";

describe("Step 1 — Live PostgreSQL Import Guard Regression Tests", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let adminPool: Pool;
  let companyId = "";
  let token = "";

  before(async () => {
    adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const tenant = await createTestTenant(adminPool, "ImpReg");
    companyId = tenant.companyId;
    const admin = await createTestUser(adminPool, companyId, "company_admin");

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    token = await loginTestUser(baseUrl, admin);

    const wc = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/work-centres", { code: "CNC", name: "CNC" });
    await apiPost(baseUrl, token, "/api/v1/machines", { work_centre_id: wc.id, code: "CNC-01", name: "CNC 1", status: "active", active_from: "2026-01-01" });
    await apiPost(baseUrl, token, "/api/v1/shifts", { code: "A", name: "Shift A", start_time: "06:00", end_time: "14:00", break_minutes: 0, nominal_minutes: 480 });
    await apiPost(baseUrl, token, "/api/v1/shifts", { code: "C", name: "Shift C", start_time: "22:00", end_time: "06:00", break_minutes: 0, nominal_minutes: 480 });
    const cust = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/customers", { code: "C1", name: "Cust" });
    const part = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/parts", { customer_id: cust.id, code: "P-1", name: "Part", unit_of_measure: "pcs" });
    await apiPost(baseUrl, token, `/api/v1/parts/${part.id}/routings`, { work_centre_id: wc.id, sequence: 1, setup_code: "S1", setup_name: "Setup 1", revision: 1, effective_from: "2026-01-01" });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (companyId) await cleanupTestTenant(adminPool, companyId);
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
    assert.equal(r1.status, 200, `intra preview failed: ${r1.status}`);
    const b1 = (await r1.json()) as { errors?: { code: string }[]; detail?: string };
    assert.ok(b1.errors?.some((e) => e.code === "OVERLAPPING_RUN"), `Expected OVERLAPPING_RUN, got ${JSON.stringify(b1)}`);

    const cross = HDR + "2026-12-01,A,CNC-01,P-1,S1,07:00,09:00,100,0,10,10,0,0,,\n";
    const r2 = await postCsv("/api/v1/imports/production/preview", cross);
    assert.equal(r2.status, 200, `cross preview failed: ${r2.status}`);
    const b2 = (await r2.json()) as { errors?: { code: string }[]; detail?: string };
    assert.ok(b2.errors?.some((e) => e.code === "OVERLAPPING_RUN"), `Expected OVERLAPPING_RUN, got ${JSON.stringify(b2)}`);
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
