/**
 * Shared live-PostgreSQL test helpers.
 * Raw SQL is used ONLY to bootstrap companies/company_settings/users (all NOT NULL cols explicit).
 * ALL masters (work centres, machines, rates, shifts, customers, parts, prices, routings, standards)
 * are created strictly through the HTTP API with explicit 2xx assertions.
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Pool } from "pg";
import { hashPassword } from "../../src/auth/security.ts";

export interface TestTenant {
  companyId: string;
  code: string;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  role: "company_admin" | "production_user" | "owner_super_admin";
}

export async function createTestTenant(pool: Pool, label: string): Promise<TestTenant> {
  const companyId = crypto.randomUUID();
  const code = `${label.toUpperCase().slice(0, 3)}-${companyId.slice(0, 6)}`;
  await pool.query(
    "INSERT INTO companies (id, code, legal_name, currency, timezone, is_active) VALUES ($1, $2, $3, 'INR', 'Asia/Kolkata', true)",
    [companyId, code, `${label} Test Tenant`],
  );
  await pool.query(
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
  return { companyId, code };
}

export async function createTestUser(
  pool: Pool,
  companyId: string | null,
  role: TestUser["role"],
  password = "TestPassword!1",
): Promise<TestUser> {
  const id = crypto.randomUUID();
  const email = `${role.replace(/_/g, "-")}-${id.slice(0, 8)}@test.local`;
  const pwHash = await hashPassword(password);
  const roleRes = await pool.query<{ id: string }>("SELECT id FROM roles WHERE code = $1 LIMIT 1", [role]);
  if (!roleRes.rows[0]) {
    throw new Error(`Role '${role}' not found in roles table.`);
  }
  await pool.query(
    `INSERT INTO users (id, company_id, email, name, password_hash, role_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, true)`,
    [id, companyId, email, `Test ${role}`, pwHash, roleRes.rows[0].id],
  );
  return { id, email, password, role };
}

export async function loginTestUser(baseUrl: string, user: TestUser): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `Login failed for ${user.email}: HTTP ${res.status} ${text}`);
  return (JSON.parse(text) as { access_token: string }).access_token;
}

export async function apiPost<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  path: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  assert.ok(
    res.status >= 200 && res.status < 300,
    `Fixture POST ${path} failed: HTTP ${res.status} — ${text}`,
  );
  return (text ? JSON.parse(text) : {}) as T;
}

export interface GoldenIds {
  wcCncId: string;
  wcVmcId: string;
  mCncId: string;
  mVmcId: string;
  shiftAId: string;
  customerId: string;
  partId: string;
  ro1Id: string;
  ro2Id: string;
}

export async function seedGoldenViaHttp(baseUrl: string, token: string): Promise<GoldenIds> {
  const wcCnc = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/work-centres", { code: "CNC", name: "CNC Turning" });
  const wcVmc = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/work-centres", { code: "VMC", name: "VMC Milling" });
  const mCnc = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/machines", {
    work_centre_id: wcCnc.id, code: "CNC-01", name: "CNC 01", status: "active", active_from: "2026-01-01",
  });
  const mVmc = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/machines", {
    work_centre_id: wcVmc.id, code: "VMC-01", name: "VMC 01", status: "active", active_from: "2026-01-01",
  });
  await apiPost(baseUrl, token, `/api/v1/machines/${mCnc.id}/rates`, {
    hourly_rate: "600.00", effective_from: "2026-01-01", includes_downtime_allowance: false, rate_inclusions_note: "",
  });
  await apiPost(baseUrl, token, `/api/v1/machines/${mVmc.id}/rates`, {
    hourly_rate: "480.00", effective_from: "2026-01-01", includes_downtime_allowance: false, rate_inclusions_note: "",
  });
  const shiftA = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/shifts", {
    code: "A", name: "Shift A", start_time: "06:00", end_time: "14:00", break_minutes: 30, nominal_minutes: 480,
  });
  const customer = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/customers", {
    code: "CUST-1", name: "Golden Customer",
  });
  const part = await apiPost<{ id: string }>(baseUrl, token, "/api/v1/parts", {
    customer_id: customer.id, code: "P-100", name: "Golden Part", unit_of_measure: "pcs",
  });
  await apiPost(baseUrl, token, "/api/v1/customer-prices", {
    customer_id: customer.id, part_id: part.id, selling_price: "24.00", tax_treatment: "exclusive_of_gst",
    gst_rate_pct: "0", effective_from: "2026-01-01",
  });
  const ro1 = await apiPost<{ id: string }>(baseUrl, token, `/api/v1/parts/${part.id}/routings`, {
    work_centre_id: wcCnc.id, sequence: 1, setup_code: "OP10-CNC", setup_name: "CNC Setup", revision: 1, effective_from: "2026-01-01",
  });
  const ro2 = await apiPost<{ id: string }>(baseUrl, token, `/api/v1/parts/${part.id}/routings`, {
    work_centre_id: wcVmc.id, sequence: 2, setup_code: "OP20-VMC", setup_name: "VMC Setup", revision: 1, effective_from: "2026-01-01",
  });
  await apiPost(baseUrl, token, `/api/v1/routings/${ro1.id}/cycle-standards`, {
    machine_id: mCnc.id, standard_cycle_seconds: 60, effective_from: "2026-01-01", reason: "Golden standard",
  });
  await apiPost(baseUrl, token, `/api/v1/routings/${ro2.id}/cycle-standards`, {
    machine_id: mVmc.id, standard_cycle_seconds: 90, effective_from: "2026-01-01", reason: "Golden standard",
  });
  return {
    wcCncId: wcCnc.id, wcVmcId: wcVmc.id, mCncId: mCnc.id, mVmcId: mVmc.id,
    shiftAId: shiftA.id, customerId: customer.id, partId: part.id, ro1Id: ro1.id, ro2Id: ro2.id,
  };
}

export async function cleanupTestTenant(pool: Pool, companyId: string): Promise<void> {
  if (!companyId) return;
  const tables = [
    "pilot_reconciliations", "action_items", "alerts", "unallocated_downtime_losses",
    "costing_results", "production_entries", "downtime_entries", "import_row_errors",
    "import_batches", "cycle_time_standards", "eligible_machines", "routing_operations",
    "customer_prices", "parts", "customers", "machine_rates", "machines", "shifts",
    "work_centres", "reason_codes", "refresh_tokens", "users", "company_settings",
  ];
  for (const t of tables) {
    try {
      if (t === "refresh_tokens") {
        await pool.query("DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE company_id = $1)", [companyId]);
      } else {
        await pool.query(`DELETE FROM ${t} WHERE company_id = $1`, [companyId]);
      }
    } catch {
      // ignore if optional table not migrated yet (e.g. reason_codes before 003)
    }
  }
  // audit_logs is intentionally append-only (DB trigger); deactivate test company instead of deleting it
  await pool.query("UPDATE companies SET is_active = false WHERE id = $1", [companyId]);
}
