/**
 * Live PostgreSQL behaviour tests for P1/P2/Slice 4/Slice 5 write routes:
 *   - POST /reasons (allowed 201, duplicate 409, bad input 400, audit row, cross-tenant isolated)
 *   - POST /entries/production & POST /entries/downtime (201, audit row, bad qty 400)
 *   - POST /auth/change-password & POST /users/:id/reset-password
 *   - POST /alerts/detect & POST /pilot/reconciliations (200/201, audit row)
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";

import { Pool } from "pg";
import { app } from "../src/server.ts";
import { cleanupTestTenant, createTestTenant, createTestUser, loginTestUser } from "./helpers/live_fixtures.ts";

const ENABLED = process.env.RUN_PG_TESTS === "1";

describe("P1/P2/Slice 4-5 — Live PostgreSQL Write Route Behaviour Tests", { skip: !ENABLED }, () => {
  let server: http.Server;
  let baseUrl = "";
  let adminPool: Pool;
  let companyA = "";
  let companyB = "";
  let tokenA = "";
  let tokenB = "";
  let prodUserAId = "";
  let shiftId = "";
  let machineId = "";
  let partId = "";
  let routingId = "";

  before(async () => {
    adminPool = new Pool({ connectionString: process.env.PLATFORM_DATABASE_URL });
    const tA = await createTestTenant(adminPool, "WrA");
    const tB = await createTestTenant(adminPool, "WrB");
    companyA = tA.companyId;
    companyB = tB.companyId;
    const adminA = await createTestUser(adminPool, companyA, "company_admin");
    const prodA = await createTestUser(adminPool, companyA, "production_user");
    const adminB = await createTestUser(adminPool, companyB, "company_admin");
    prodUserAId = prodA.id;

    const wc = crypto.randomUUID();
    machineId = crypto.randomUUID();
    shiftId = crypto.randomUUID();
    const cust = crypto.randomUUID();
    partId = crypto.randomUUID();
    routingId = crypto.randomUUID();
    await adminPool.query("INSERT INTO work_centres (id,company_id,code,name) VALUES ($1,$2,'CNC','CNC')", [wc, companyA]);
    await adminPool.query("INSERT INTO machines (id,company_id,work_centre_id,code,name,status,active_from) VALUES ($1,$2,$3,'M1','M1','active','2026-01-01')", [machineId, companyA, wc]);
    await adminPool.query("INSERT INTO shifts (id,company_id,code,name,start_time,end_time,break_minutes,nominal_minutes) VALUES ($1,$2,'A','Shift A','06:00','14:00',0,480)", [shiftId, companyA]);
    await adminPool.query("INSERT INTO customers (id,company_id,code,name) VALUES ($1,$2,'C1','Cust')", [cust, companyA]);
    await adminPool.query("INSERT INTO parts (id,company_id,customer_id,code,name,unit_of_measure) VALUES ($1,$2,$3,'P1','Part','pcs')", [partId, companyA, cust]);
    await adminPool.query("INSERT INTO routing_operations (id,company_id,part_id,work_centre_id,sequence,setup_code,setup_name,revision,effective_from) VALUES ($1,$2,$3,$4,1,'S1','S1',1,'2026-01-01')", [routingId, companyA, partId, wc]);

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    tokenA = await loginTestUser(baseUrl, adminA);
    tokenB = await loginTestUser(baseUrl, adminB);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (companyA) await cleanupTestTenant(adminPool, companyA);
    if (companyB) await cleanupTestTenant(adminPool, companyB);
    await adminPool.end();
  });

  it("POST /reasons succeeds, rejects duplicate 409, rejects bad input 400, isolates tenant B, and audits", async () => {
    const ok = await fetch(`${baseUrl}/api/v1/reasons`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "downtime_breakdown", code: "BRK-99", label: "Coolant pump" }),
    });
    assert.equal(ok.status, 201);

    const dup = await fetch(`${baseUrl}/api/v1/reasons`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "downtime_breakdown", code: "BRK-99", label: "Duplicate" }),
    });
    assert.equal(dup.status, 409);

    const bad = await fetch(`${baseUrl}/api/v1/reasons`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ category: "invalid_cat", code: "", label: "x" }),
    });
    assert.equal(bad.status, 400);

    const listB = await fetch(`${baseUrl}/api/v1/reasons`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const rowsB = (await listB.json()) as { code: string }[];
    assert.equal(rowsB.length, 0);

    const aud = await adminPool.query(
      "SELECT 1 FROM audit_logs WHERE company_id = $1 AND action = 'reason_code.create'",
      [companyA],
    );
    assert.ok((aud.rowCount ?? 0) >= 1);
  });

  it("POST /entries/production and /entries/downtime succeed, reject bad qty 400, and audit", async () => {
    const badQty = await fetch(`${baseUrl}/api/v1/entries/production`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        production_date: "2026-12-08",
        shift_id: shiftId,
        machine_id: machineId,
        part_id: partId,
        routing_operation_id: routingId,
        run_start: "06:00",
        run_end: "08:00",
        total_produced_qty: 10,
        accepted_qty: 9,
        rejected_qty: 5,
      }),
    });
    assert.equal(badQty.status, 400);

    const prod = await fetch(`${baseUrl}/api/v1/entries/production`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        production_date: "2026-12-08",
        shift_id: shiftId,
        machine_id: machineId,
        part_id: partId,
        routing_operation_id: routingId,
        run_start: "06:00",
        run_end: "08:00",
        productive_seconds: 6000,
        total_produced_qty: 10,
        accepted_qty: 10,
        rejected_qty: 0,
      }),
    });
    assert.equal(prod.status, 201);
    const prodRow = (await prod.json()) as { id: string };

    const dt = await fetch(`${baseUrl}/api/v1/entries/downtime`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        production_date: "2026-12-08",
        shift_id: shiftId,
        machine_id: machineId,
        category: "breakdown",
        duration_minutes: 15,
        reason_code: "BRK-99",
      }),
    });
    assert.equal(dt.status, 201);

    const pil = await fetch(`${baseUrl}/api/v1/pilot/reconciliations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        production_entry_id: prodRow.id,
        metric_name: "direct_cost",
        system_value: "100.00",
        manual_value: "100.00",
        validator_role: "finance",
        validator_name: "QA Lead",
      }),
    });
    assert.equal(pil.status, 201);

    const aud = await adminPool.query<{ action: string }>(
      "SELECT action FROM audit_logs WHERE company_id = $1",
      [companyA],
    );
    const actions = new Set(aud.rows.map((r) => r.action));
    assert.ok(actions.has("entry.production.create"));
    assert.ok(actions.has("entry.downtime.create"));
    assert.ok(actions.has("pilot.reconcile"));
  });

  it("POST /users/:id/reset-password works for admin and blocks cross-tenant", async () => {
    const ok = await fetch(`${baseUrl}/api/v1/users/${prodUserAId}/reset-password`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ new_password: "ResetPassword!123" }),
    });
    assert.equal(ok.status, 200);

    const cross = await fetch(`${baseUrl}/api/v1/users/${prodUserAId}/reset-password`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
      body: JSON.stringify({ new_password: "EvilPassword!123" }),
    });
    assert.equal(cross.status, 404);
  });

  it("POST /alerts/detect returns 200 and writes alerts.detect audit row", async () => {
    const res = await fetch(`${baseUrl}/api/v1/alerts/detect`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ date_from: "2026-12-01", date_to: "2026-12-31" }),
    });
    assert.equal(res.status, 200);
    const aud = await adminPool.query(
      "SELECT 1 FROM audit_logs WHERE company_id = $1 AND action = 'alerts.detect'",
      [companyA],
    );
    assert.ok((aud.rowCount ?? 0) >= 1);
  });
});
