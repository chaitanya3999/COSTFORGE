import { Pool, type PoolClient } from "pg";

import { config } from "./config.ts";

/** Tenant-scoped pool — MUST connect as non-superuser, non-BYPASSRLS role `costforge_app`. */
export const appPool = new Pool({
  connectionString: config.DATABASE_URL,
  max: 20,
});

/** Platform pool — separate DB role used ONLY for auth, migrations, and audited platform routes. */
export const platformPool = new Pool({
  connectionString: config.PLATFORM_DATABASE_URL,
  max: 5,
});

/** Backwards-compatible alias pointing to tenant-scoped appPool. */
export const pool = appPool;

/**
 * Execute a query block strictly scoped to `companyId` under PostgreSQL FORCE RLS.
 * NO `app.bypass_rls` GUC exists anywhere in CostForge.
 */
export async function withTenantTransaction<T>(
  companyId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  if (!companyId || !/^[0-9a-f-]{36}$/i.test(companyId)) {
    throw new Error("withTenantTransaction requires a valid UUID companyId");
  }
  const client = await appPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_company_id', $1, true)", [companyId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Execute a platform/auth operation on the separate `platformPool` role.
 */
export async function withPlatformTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await platformPool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function closePools(): Promise<void> {
  await Promise.all([appPool.end(), platformPool.end()]);
}
