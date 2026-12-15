/**
 * Item 2 — Live PostgreSQL Golden End-to-End Test (isolated temp tenant via live_fixtures).
 * Seeds CNC-01 (₹600/h, 60s), VMC-01 (₹480/h, 90s), P-100, ₹24 excl. GST, Shift A.
 * Uploads CSV fixtures via HTTP /imports/.../commit, calls /costing/recalculate,
 * and asserts exact Dashboard A and Dashboard B figures (PDF pp. 3-4).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { Pool } from "pg";
import { app } from "../src/server.ts";
import { cleanupTestTenant, createTestTenant, createTestUser, loginTestUser } from "./helpers/live_fixtures.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "fixtures");

describe("Item 2 — Live PostgreSQL Golden End-to-End (HTTP Import → Recalculate → Dashboards A/B)", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let adminPool: Pool;
  let companyId = "";
  let token = "";

  before(async () => {
    adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const tenant = await createTestTenant(adminPool, "Golden");
    companyId = tenant.companyId;
    const admin = await createTestUser(adminPool, companyId, "company_admin");

    const wcCnc = crypto.randomUUID();
    const wcVmc = crypto.randomUUID();
    const mCnc = crypto.randomUUID();
    const mVmc = crypto.randomUUID();
    const custId = crypto.randomUUID();
    const partId = crypto.randomUUID();
    const ro1 = crypto.randomUUID();
    const ro2 = crypto.randomUUID();
    const shiftA = crypto.randomUUID();

    await adminPool.query(
      "INSERT INTO work_centres (id, company_id, code, name) VALUES ($1,$3,'CNC','CNC'), ($2,$3,'VMC','VMC')",
      [wcCnc, wcVmc, companyId],
    );
    await adminPool.query(
      `INSERT INTO machines (id, company_id, work_centre_id, code, name, status, active_from)
       VALUES ($1,$3,$4,'CNC-01','CNC 01','active','2026-01-01'),
              ($2,$3,$5,'VMC-01','VMC 01','active','2026-01-01')`,
      [mCnc, mVmc, companyId, wcCnc, wcVmc],
    );
    await adminPool.query(
      `INSERT INTO machine_rates (id, company_id, machine_id, hourly_rate, effective_from, includes_downtime_allowance)
       VALUES (gen_random_uuid(),$1,$2,600.000000,'2026-01-01',false),
              (gen_random_uuid(),$1,$3,480.000000,'2026-01-01',false)`,
      [companyId, mCnc, mVmc],
    );
    await adminPool.query(
      "INSERT INTO shifts (id, company_id, code, name, start_time, end_time, break_minutes, nominal_minutes) VALUES ($1,$2,'A','Shift A','06:00','14:00',30,480)",
      [shiftA, companyId],
    );
    await adminPool.query(
      "INSERT INTO customers (id, company_id, code, name) VALUES ($1,$2,'CUST-1','Golden Customer')",
      [custId, companyId],
    );
    await adminPool.query(
      "INSERT INTO parts (id, company_id, customer_id, code, name, unit_of_measure) VALUES ($1,$2,$3,'P-100','Golden Part','pcs')",
      [partId, companyId, custId],
    );
    await adminPool.query(
      `INSERT INTO customer_prices (id, company_id, customer_id, part_id, selling_price, tax_treatment, gst_rate_pct, effective_from)
       VALUES (gen_random_uuid(),$1,$2,$3,24.000000,'exclusive_of_gst',0,'2026-01-01')`,
      [companyId, custId, partId],
    );
    await adminPool.query(
      `INSERT INTO routing_operations (id, company_id, part_id, work_centre_id, sequence, setup_code, setup_name, revision, effective_from)
       VALUES ($1,$3,$4,$5,1,'OP10-CNC','CNC Setup',1,'2026-01-01'),
              ($2,$3,$4,$6,2,'OP20-VMC','VMC Setup',1,'2026-01-01')`,
      [ro1, ro2, companyId, partId, wcCnc, wcVmc],
    );
    await adminPool.query(
      `INSERT INTO cycle_time_standards (id, company_id, routing_operation_id, machine_id, standard_cycle_seconds, revision, effective_from)
       VALUES (gen_random_uuid(),$1,$2,$4,60,1,'2026-01-01'),
              (gen_random_uuid(),$1,$3,$5,90,1,'2026-01-01')`,
      [companyId, ro1, ro2, mCnc, mVmc],
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    token = await loginTestUser(baseUrl, admin);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (companyId) await cleanupTestTenant(adminPool, companyId);
    await adminPool.end();
  });

  async function uploadFixture(type: "production" | "downtime", filename: string) {
    const content = fs.readFileSync(path.join(FIXTURES_DIR, filename));
    const form = new FormData();
    form.append("file", new Blob([content], { type: "text/csv" }), filename);
    const res = await fetch(`${baseUrl}/api/v1/imports/${type}/commit`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(res.status, 201, `Upload ${filename} failed: ${res.status}`);
    const body = (await res.json()) as { status: string; valid_rows: number; error_rows: number };
    assert.equal(body.status, "committed");
    assert.equal(body.error_rows, 0);
    return body;
  }

  it("matches exact golden Dashboard A and Dashboard B figures end-to-end", async () => {
    const prodUp = await uploadFixture("production", "golden_production.csv");
    assert.equal(prodUp.valid_rows, 2);

    const rec1 = await fetch(`${baseUrl}/api/v1/costing/recalculate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ date_from: "2026-12-10", date_to: "2026-12-10" }),
    });
    assert.equal(rec1.status, 200);

    const resA = await fetch(`${baseUrl}/api/v1/dashboards/a?date_from=2026-12-10&date_to=2026-12-10`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(resA.status, 200);
    const dashA = (await resA.json()) as {
      kpis: {
        production_quantity: number;
        customer_revenue: string;
        manufacturing_cost: string;
        profit_loss: string;
        machine_cost_margin_pct: string;
      };
    };
    assert.equal(dashA.kpis.production_quantity, 100);
    assert.equal(dashA.kpis.customer_revenue, "2400.00");
    assert.equal(dashA.kpis.manufacturing_cost, "2533.33");
    assert.equal(dashA.kpis.profit_loss, "-133.33");
    assert.equal(dashA.kpis.machine_cost_margin_pct, "-5.56");

    const stdRes = await adminPool.query<{ std_sum: string }>(
      "SELECT SUM(standard_cost_per_piece * 100)::numeric(18,2)::text AS std_sum FROM costing_results WHERE company_id = $1 AND superseded_at IS NULL",
      [companyId],
    );
    assert.equal(stdRes.rows[0]?.std_sum, "2200.00");
    assert.equal((Number(dashA.kpis.manufacturing_cost) - Number(stdRes.rows[0]?.std_sum)).toFixed(2), "333.33");

    const dtUp = await uploadFixture("downtime", "golden_downtime.csv");
    assert.equal(dtUp.valid_rows, 1);

    const rec2 = await fetch(`${baseUrl}/api/v1/costing/recalculate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ date_from: "2026-12-10", date_to: "2026-12-10" }),
    });
    assert.equal(rec2.status, 200);

    const resB = await fetch(`${baseUrl}/api/v1/dashboards/b?date_from=2026-12-10&date_to=2026-12-10`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(resB.status, 200);
    const dashB = (await resB.json()) as {
      kpis: { manufacturing_cost: string; profit_loss: string; allocated_breakdown_cost: string };
    };
    assert.equal(dashB.kpis.manufacturing_cost, "2773.33");
    assert.equal(dashB.kpis.profit_loss, "-373.33");
    assert.equal(dashB.kpis.allocated_breakdown_cost, "240.00");
    assert.equal((Number(dashB.kpis.manufacturing_cost) - Number(dashA.kpis.manufacturing_cost)).toFixed(2), "240.00");
  });
});
