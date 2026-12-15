/**
 * Authoritative CostForge v2 migration runner (Gate 5).
 * - Advisory lock serializes concurrent runs.
 * - Each migration runs in its own transaction.
 * - SHA-256 checksum drift ALWAYS fails loudly (zero silent bypass).
 * - Explicit `--rebaseline` CLI flag updates stored checksums AND logs an audit_logs row.
 * - provisionRoles() ONLY creates roles and sets env-supplied passwords (zero GRANT/REVOKE).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { closePools, platformPool } from "./db.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../sql/migrations");
const ADVISORY_LOCK_ID = 7429103;

function sha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

export function verifyMigrationChecksum(
  file: string,
  storedChecksum: string,
  diskSql: string,
): void {
  const diskChecksum = sha256(diskSql);
  if (storedChecksum !== diskChecksum) {
    throw new Error(
      `MIGRATION CHECKSUM DRIFT on ${file}: stored=${storedChecksum}, disk=${diskChecksum}. Refusing to proceed. Put changes in a new numbered migration file, or run explicitly with --rebaseline for dev DBs.`,
    );
  }
}

function assertNonDefaultPassword(envName: string, value: string | undefined): string {
  if (!value || value.trim().length < 8) {
    throw new Error(`Missing or weak ${envName} (must be >= 8 characters)`);
  }
  if (
    process.env.NODE_ENV === "production" &&
    (value.includes("change_me") || value === "ci_password")
  ) {
    throw new Error(`Production refuses default password for ${envName}`);
  }
  return value;
}

/** ONLY creates roles and sets env-supplied passwords. All GRANT/REVOKE live in numbered migrations. */
async function provisionRoles(client: import("pg").PoolClient): Promise<void> {
  const appPassword = assertNonDefaultPassword(
    "APP_ROLE_PASSWORD",
    process.env.APP_ROLE_PASSWORD ?? "change_me_app_role",
  );
  const platformPassword = assertNonDefaultPassword(
    "PLATFORM_ROLE_PASSWORD",
    process.env.PLATFORM_ROLE_PASSWORD ?? "change_me_platform_role",
  );

  await client.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'costforge_app') THEN
         EXECUTE format('CREATE ROLE costforge_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', $1);
       END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'costforge_platform') THEN
         EXECUTE format('CREATE ROLE costforge_platform LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', $2);
       END IF;
     END $$;`
      .replace("$1", `'${appPassword.replaceAll("'", "''")}'`)
      .replace("$2", `'${platformPassword.replaceAll("'", "''")}'`),
  );
}

export interface RebaselineOptions {
  rebaseline?: boolean;
  confirmRebaseline?: boolean;
  migrations?: string[];
}

export function validateRebaselineArgs(
  opts: RebaselineOptions,
  nodeEnv: string = process.env.NODE_ENV ?? "development",
): void {
  if (!opts.rebaseline) return;
  if (nodeEnv === "production") {
    throw new Error("REFUSED: --rebaseline is strictly forbidden when NODE_ENV=production.");
  }
  if (!opts.confirmRebaseline) {
    throw new Error("REFUSED: --rebaseline requires explicit --confirm-rebaseline flag.");
  }
  if (!opts.migrations || opts.migrations.length === 0) {
    throw new Error("REFUSED: --rebaseline requires naming migration(s) via --migration <file.sql>.");
  }
}

export async function runMigrations(opts: RebaselineOptions = {}): Promise<string[]> {
  validateRebaselineArgs(opts);
  const targetSet = new Set(opts.migrations ?? []);
  const client = await platformPool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_ID]);
    await provisionRoles(client);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name VARCHAR(255) PRIMARY KEY,
        checksum VARCHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      const checksum = sha256(sql);
      const existing = await client.query<{ name: string; checksum: string }>(
        "SELECT name, checksum FROM schema_migrations WHERE name = $1",
        [file],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        const stored = existing.rows[0]!.checksum;
        if (stored !== checksum) {
          if (opts.rebaseline && targetSet.has(file)) {
            await client.query("BEGIN");
            try {
              await client.query(
                "UPDATE schema_migrations SET checksum = $2, applied_at = now() WHERE name = $1",
                [file, checksum],
              );
              await client.query(
                `INSERT INTO audit_logs (id, company_id, actor_email, actor_role, action, entity_type, entity_id, before_json, after_json)
                 VALUES (gen_random_uuid(), NULL, 'cli:migrate', 'migrator', 'migration.rebaseline', 'schema_migration', $1, $2::jsonb, $3::jsonb)`,
                [file, JSON.stringify({ checksum: stored }), JSON.stringify({ checksum })],
              );
              await client.query("COMMIT");
              console.log(`Rebaselined checksum for ${file} (audited).`);
            } catch (err) {
              await client.query("ROLLBACK");
              throw err;
            }
          } else {
            verifyMigrationChecksum(file, stored, sql);
          }
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
          file,
          checksum,
        ]);
        await client.query("COMMIT");
        applied.push(file);
        console.log(`Applied migration: ${file} (sha256=${checksum.slice(0, 12)}...)`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_ID]);
    client.release();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const rebaseline = args.includes("--rebaseline");
  const confirmRebaseline = args.includes("--confirm-rebaseline");
  const migrations: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--migration" && args[i + 1]) {
      migrations.push(args[i + 1]!);
    }
  }
  runMigrations({ rebaseline, confirmRebaseline, migrations })
    .then(async (applied) => {
      console.log(`Migrations complete (${applied.length} newly applied).`);
      await closePools();
    })
    .catch(async (err) => {
      console.error(err);
      await closePools();
      process.exit(1);
    });
}
