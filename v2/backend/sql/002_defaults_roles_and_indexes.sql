-- Gate 1, Gate 5 & Gate 9: DB-side DEFAULT now(), non-superuser app role template & indexes.
-- Run as PostgreSQL superuser once after initial schema migration.

-- 1. Gate 5: Add DB-side DEFAULT now() to all created_at / updated_at columns
ALTER TABLE companies ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE company_settings ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE users ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE refresh_tokens ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE audit_logs ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE machine_rates ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE customer_prices ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE cycle_time_standards ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE import_batches ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE production_entries ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE downtime_entries ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE costing_results ALTER COLUMN computed_at SET DEFAULT now();
ALTER TABLE unallocated_downtime_losses ALTER COLUMN computed_at SET DEFAULT now();
ALTER TABLE alerts ALTER COLUMN first_detected_at SET DEFAULT now();
ALTER TABLE alerts ALTER COLUMN last_material_change_at SET DEFAULT now();
ALTER TABLE action_items ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE pilot_reconciliations ALTER COLUMN checked_at SET DEFAULT now();

-- 2. Gate 1: Separate non-superuser, non-BYPASSRLS role for application traffic
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'costforge_app') THEN
    CREATE ROLE costforge_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD 'change_me_app_role';
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO costforge_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO costforge_app;
-- Enforce append-only on audit_logs at GRANT level in addition to trigger
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM costforge_app;

-- 3. Gate 9: Composite indexes for 41 machines x 12 months dashboard & drill-down queries
CREATE INDEX IF NOT EXISTS ix_prod_entries_company_date_machine
  ON production_entries (company_id, production_date, machine_id) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_downtime_entries_company_date_machine
  ON downtime_entries (company_id, production_date, machine_id) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_costing_results_active_period
  ON costing_results (company_id, production_date, machine_id, part_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_unalloc_dt_active_period
  ON unallocated_downtime_losses (company_id, production_date, machine_id) WHERE superseded_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_audit_logs_company_created
  ON audit_logs (company_id, created_at DESC);
