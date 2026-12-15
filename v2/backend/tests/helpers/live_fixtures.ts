/**
 * Shared live-PostgreSQL test helpers (used by golden_e2e, imports_regression, etc.).
 * Works identically on both v1-migrated DBs (without DB DEFAULTs) and fresh v2 DBs.
 */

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
    throw new Error(`Role '${role}' not found in roles table. Run seed or migration first.`);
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
  if (res.status !== 200) {
    throw new Error(`Login failed for ${user.email}: HTTP ${res.status}`);
  }
  return ((await res.json()) as { access_token: string }).access_token;
}

export async function cleanupTestTenant(pool: Pool, companyId: string): Promise<void> {
  const tables = [
    "pilot_reconciliations",
    "action_items",
    "alerts",
    "unallocated_downtime_losses",
    "costing_results",
    "production_entries",
    "downtime_entries",
    "import_row_errors",
    "import_batches",
    "cycle_time_standards",
    "eligible_machines",
    "routing_operations",
    "customer_prices",
    "parts",
    "customers",
    "machine_rates",
    "machines",
    "shifts",
    "work_centres",
    "refresh_tokens",
    "users",
    "company_settings",
  ];
  for (const t of tables) {
    if (t === "refresh_tokens") {
      await pool.query(
        "DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE company_id = $1)",
        [companyId],
      );
    } else {
      await pool.query(`DELETE FROM ${t} WHERE company_id = $1`, [companyId]);
    }
  }
  await pool.query("DELETE FROM companies WHERE id = $1", [companyId]);
}
