-- CostForge v2 Authoritative Migration 001: Complete PostgreSQL 16 Schema, RLS (no bypass_rls GUC),
-- Composite Tenant FKs, EXCLUDE constraints, NULLS NOT DISTINCT, DEFAULT now(), Append-Only Audit & Indexes.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ── Tenancy, Auth, RBAC & Audit ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS companies (
  id UUID PRIMARY KEY,
  code VARCHAR(64) NOT NULL UNIQUE,
  legal_name VARCHAR(255) NOT NULL,
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS company_settings (
  company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  price_tax_treatment VARCHAR(32) NOT NULL DEFAULT 'exclusive_of_gst',
  default_price_uom VARCHAR(32) NOT NULL DEFAULT 'per_piece',
  productive_time_mode VARCHAR(48) NOT NULL DEFAULT 'require_verified_else_estimated',
  quality_cost_treatment VARCHAR(48) NOT NULL DEFAULT 'accepted_only_no_scrap_credit',
  rework_treatment VARCHAR(48) NOT NULL DEFAULT 'exclude_from_accepted',
  downtime_allocation_method VARCHAR(48) NOT NULL DEFAULT 'proportional_productive_minutes',
  other_downtime_policy VARCHAR(48) NOT NULL DEFAULT 'track_separately_exclude_from_allocation',
  unallocated_downtime_policy VARCHAR(48) NOT NULL DEFAULT 'hold_as_unallocated_shift_loss',
  rounding_mode VARCHAR(24) NOT NULL DEFAULT 'ROUND_HALF_UP',
  currency_decimal_places INT NOT NULL DEFAULT 2,
  unit_cost_decimal_places INT NOT NULL DEFAULT 2,
  qty_reconciliation_mode VARCHAR(32) NOT NULL DEFAULT 'strict_error',
  import_commit_mode VARCHAR(32) NOT NULL DEFAULT 'all_or_nothing',
  backdated_recalc_mode VARCHAR(40) NOT NULL DEFAULT 'mark_stale_and_prompt_recalc',
  include_material_cost BOOLEAN NOT NULL DEFAULT FALSE,
  include_tooling_cost BOOLEAN NOT NULL DEFAULT FALSE,
  external_llm_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  alert_thresholds_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  pilot_validators_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  confirmation_status_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS permissions (
  id UUID PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE RESTRICT,
  email VARCHAR(255) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_users_company_id UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  family_id UUID NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE RESTRICT,
  actor_user_id UUID,
  actor_email VARCHAR(255) NOT NULL,
  actor_role VARCHAR(40) NOT NULL,
  action VARCHAR(120) NOT NULL,
  entity_type VARCHAR(80) NOT NULL,
  entity_id VARCHAR(120),
  before_json JSONB,
  after_json JSONB,
  request_id VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ── Master Data ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS work_centres (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_work_centres_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_work_centres_company_code UNIQUE (company_id, code)
);

CREATE TABLE IF NOT EXISTS machines (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  work_centre_id UUID NOT NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'active',
  active_from DATE NOT NULL DEFAULT CURRENT_DATE,
  active_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_machines_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_machines_company_code UNIQUE (company_id, code),
  CONSTRAINT fk_machines_work_centre_tenant FOREIGN KEY (company_id, work_centre_id)
    REFERENCES work_centres(company_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS machine_rates (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  machine_id UUID NOT NULL,
  hourly_rate NUMERIC(18,6) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE,
  includes_downtime_allowance BOOLEAN NOT NULL DEFAULT FALSE,
  rate_inclusions_note TEXT NOT NULL DEFAULT '',
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_machine_rates_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_machine_rates_machine_tenant FOREIGN KEY (company_id, machine_id)
    REFERENCES machines(company_id, id) ON DELETE RESTRICT
);

ALTER TABLE machine_rates ADD CONSTRAINT ex_machine_rates_no_overlap
  EXCLUDE USING gist (
    company_id WITH =,
    machine_id WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
  );

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  contact_email VARCHAR(255),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_customers_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_customers_company_code UNIQUE (company_id, code)
);

CREATE TABLE IF NOT EXISTS parts (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(255) NOT NULL,
  unit_of_measure VARCHAR(32) NOT NULL DEFAULT 'pcs',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_parts_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_parts_company_code UNIQUE (company_id, code),
  CONSTRAINT fk_parts_customer_tenant FOREIGN KEY (company_id, customer_id)
    REFERENCES customers(company_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS customer_prices (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id UUID NOT NULL,
  part_id UUID NOT NULL,
  selling_price NUMERIC(18,6) NOT NULL,
  unit_of_measure VARCHAR(32) NOT NULL DEFAULT 'pcs',
  tax_treatment VARCHAR(32) NOT NULL DEFAULT 'exclusive_of_gst',
  gst_rate_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  effective_from DATE NOT NULL,
  effective_to DATE,
  notes TEXT NOT NULL DEFAULT '',
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_customer_prices_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_customer_prices_customer_tenant FOREIGN KEY (company_id, customer_id)
    REFERENCES customers(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_customer_prices_part_tenant FOREIGN KEY (company_id, part_id)
    REFERENCES parts(company_id, id) ON DELETE RESTRICT
);

ALTER TABLE customer_prices ADD CONSTRAINT ex_customer_prices_no_overlap
  EXCLUDE USING gist (
    company_id WITH =,
    customer_id WITH =,
    part_id WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
  );

CREATE TABLE IF NOT EXISTS routing_operations (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  part_id UUID NOT NULL,
  work_centre_id UUID NOT NULL,
  sequence INT NOT NULL,
  setup_code VARCHAR(64) NOT NULL,
  setup_name VARCHAR(255) NOT NULL,
  revision INT NOT NULL DEFAULT 1,
  effective_from DATE NOT NULL,
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_routing_operations_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_routing_ops_part_tenant FOREIGN KEY (company_id, part_id)
    REFERENCES parts(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_routing_ops_wc_tenant FOREIGN KEY (company_id, work_centre_id)
    REFERENCES work_centres(company_id, id) ON DELETE RESTRICT
);

ALTER TABLE routing_operations ADD CONSTRAINT ex_routing_ops_no_overlap
  EXCLUDE USING gist (
    company_id WITH =,
    part_id WITH =,
    setup_code WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
  );

CREATE TABLE IF NOT EXISTS eligible_machines (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  routing_operation_id UUID NOT NULL,
  machine_id UUID NOT NULL,
  is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT uq_eligible_machine_op UNIQUE (company_id, routing_operation_id, machine_id),
  CONSTRAINT fk_eligible_op_tenant FOREIGN KEY (company_id, routing_operation_id)
    REFERENCES routing_operations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_eligible_machine_tenant FOREIGN KEY (company_id, machine_id)
    REFERENCES machines(company_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS cycle_time_standards (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  routing_operation_id UUID NOT NULL,
  machine_id UUID,
  standard_cycle_seconds INT NOT NULL,
  revision INT NOT NULL DEFAULT 1,
  effective_from DATE NOT NULL,
  effective_to DATE,
  reason TEXT NOT NULL DEFAULT '',
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_cycle_standards_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_cycle_std_op_tenant FOREIGN KEY (company_id, routing_operation_id)
    REFERENCES routing_operations(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_cycle_std_machine_tenant FOREIGN KEY (company_id, machine_id)
    REFERENCES machines(company_id, id) ON DELETE RESTRICT
);

ALTER TABLE cycle_time_standards ADD CONSTRAINT ex_cycle_standards_no_overlap
  EXCLUDE USING gist (
    company_id WITH =,
    routing_operation_id WITH =,
    COALESCE(machine_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
    daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
  );

CREATE TABLE IF NOT EXISTS shifts (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_minutes INT NOT NULL DEFAULT 30,
  nominal_minutes INT NOT NULL DEFAULT 480,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT uq_shifts_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_shifts_company_code UNIQUE (company_id, code)
);

-- ── Imports, Costing, Advisor & Pilot ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS import_batches (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  import_type VARCHAR(24) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_hash VARCHAR(64) NOT NULL,
  file_size_bytes INT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'previewed',
  total_rows INT NOT NULL DEFAULT 0,
  valid_rows INT NOT NULL DEFAULT 0,
  error_rows INT NOT NULL DEFAULT 0,
  duplicate_rows INT NOT NULL DEFAULT 0,
  commit_mode VARCHAR(32) NOT NULL DEFAULT 'all_or_nothing',
  replaces_batch_id UUID,
  uploaded_by UUID,
  voided_at TIMESTAMPTZ,
  voided_by UUID,
  void_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  committed_at TIMESTAMPTZ,
  CONSTRAINT uq_import_batches_company_id UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS import_row_errors (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  batch_id UUID NOT NULL,
  row_number INT NOT NULL,
  column_name VARCHAR(64),
  severity VARCHAR(16) NOT NULL,
  code VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  raw_row_json JSONB,
  CONSTRAINT fk_import_row_errors_batch_tenant FOREIGN KEY (company_id, batch_id)
    REFERENCES import_batches(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS production_entries (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  import_batch_id UUID NOT NULL,
  production_date DATE NOT NULL,
  shift_id UUID NOT NULL,
  machine_id UUID NOT NULL,
  part_id UUID NOT NULL,
  routing_operation_id UUID NOT NULL,
  run_start TIME NOT NULL,
  run_end TIME NOT NULL,
  elapsed_seconds INT NOT NULL,
  productive_seconds INT,
  productive_time_source VARCHAR(40) NOT NULL DEFAULT 'missing',
  setup_changeover_seconds INT,
  total_produced_qty INT NOT NULL,
  accepted_qty INT NOT NULL,
  rejected_qty INT NOT NULL,
  rework_qty INT NOT NULL DEFAULT 0,
  rejection_reason VARCHAR(500),
  scrap_value NUMERIC(18,6) NOT NULL DEFAULT 0,
  tool_changes INT,
  material_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  operator_note VARCHAR(500),
  row_fingerprint VARCHAR(64) NOT NULL,
  voided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_production_entries_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_prod_entries_batch_tenant FOREIGN KEY (company_id, import_batch_id) REFERENCES import_batches(company_id, id),
  CONSTRAINT fk_prod_entries_shift_tenant FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id),
  CONSTRAINT fk_prod_entries_machine_tenant FOREIGN KEY (company_id, machine_id) REFERENCES machines(company_id, id),
  CONSTRAINT fk_prod_entries_part_tenant FOREIGN KEY (company_id, part_id) REFERENCES parts(company_id, id),
  CONSTRAINT fk_prod_entries_routing_tenant FOREIGN KEY (company_id, routing_operation_id) REFERENCES routing_operations(company_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_prod_fingerprint_active
  ON production_entries (company_id, row_fingerprint) WHERE voided_at IS NULL;

CREATE TABLE IF NOT EXISTS downtime_entries (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  import_batch_id UUID NOT NULL,
  production_date DATE NOT NULL,
  shift_id UUID NOT NULL,
  machine_id UUID NOT NULL,
  category VARCHAR(24) NOT NULL,
  duration_minutes INT NOT NULL,
  reason_code VARCHAR(64),
  reason_description VARCHAR(500),
  voided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_downtime_entries_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_downtime_entries_batch_tenant FOREIGN KEY (company_id, import_batch_id) REFERENCES import_batches(company_id, id),
  CONSTRAINT fk_downtime_entries_shift_tenant FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id),
  CONSTRAINT fk_downtime_entries_machine_tenant FOREIGN KEY (company_id, machine_id) REFERENCES machines(company_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_downtime_active
  ON downtime_entries (company_id, production_date, shift_id, machine_id, category, reason_code)
  NULLS NOT DISTINCT WHERE voided_at IS NULL;

CREATE TABLE IF NOT EXISTS costing_results (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  production_entry_id UUID NOT NULL,
  production_date DATE NOT NULL,
  shift_id UUID NOT NULL,
  machine_id UUID NOT NULL,
  part_id UUID NOT NULL,
  routing_operation_id UUID NOT NULL,
  engine_version VARCHAR(32) NOT NULL,
  machine_rate_id UUID,
  cycle_standard_id UUID,
  hourly_rate_used NUMERIC(18,6),
  standard_cycle_sec NUMERIC(18,6),
  actual_cycle_sec NUMERIC(18,6),
  cycle_variance_sec NUMERIC(18,6),
  cycle_variance_pct NUMERIC(18,6),
  standard_cost_per_piece NUMERIC(18,6),
  actual_direct_cost_per_piece NUMERIC(18,6),
  batch_direct_cost NUMERIC(18,6),
  rework_pool_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  scrap_value NUMERIC(18,6) NOT NULL DEFAULT 0,
  productive_seconds_used INT,
  productive_time_source VARCHAR(40) NOT NULL,
  allocated_breakdown_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  allocated_blockage_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  allocated_other_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  allocated_downtime_total NUMERIC(18,6) NOT NULL DEFAULT 0,
  batch_total_cost NUMERIC(18,6),
  data_quality VARCHAR(24) NOT NULL,
  quality_notes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  settings_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_stale BOOLEAN NOT NULL DEFAULT FALSE,
  superseded_at TIMESTAMPTZ,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_costing_results_company_id UNIQUE (company_id, id),
  CONSTRAINT fk_costing_results_entry_tenant FOREIGN KEY (company_id, production_entry_id) REFERENCES production_entries(company_id, id)
);

CREATE TABLE IF NOT EXISTS unallocated_downtime_losses (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  production_date DATE NOT NULL,
  shift_id UUID NOT NULL,
  machine_id UUID NOT NULL,
  breakdown_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  blockage_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  other_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  total_unallocated_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  tracked_other_excluded_cost NUMERIC(18,6) NOT NULL DEFAULT 0,
  reason VARCHAR(80) NOT NULL,
  superseded_at TIMESTAMPTZ,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  fingerprint VARCHAR(64) NOT NULL,
  category VARCHAR(40) NOT NULL,
  severity VARCHAR(16) NOT NULL,
  title VARCHAR(255) NOT NULL,
  confirmed_finding TEXT NOT NULL,
  hypotheses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  recommended_actions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  estimated_opportunity_note TEXT,
  source_metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  metric_value NUMERIC(18,6) NOT NULL,
  baseline_value NUMERIC(18,6),
  llm_provider VARCHAR(64) NOT NULL DEFAULT 'template_mock',
  llm_validation_status VARCHAR(32) NOT NULL DEFAULT 'disabled',
  is_price_sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  status VARCHAR(32) NOT NULL DEFAULT 'open',
  occurrence_count INT NOT NULL DEFAULT 1,
  first_detected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_material_change_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_alerts_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_alerts_company_fingerprint UNIQUE (company_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS action_items (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  alert_id UUID NOT NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_user_id UUID NOT NULL,
  due_date DATE NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'assigned',
  baseline_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  verification_snapshot_json JSONB,
  verification_notes TEXT,
  verified_by UUID,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_action_items_alert_tenant FOREIGN KEY (company_id, alert_id)
    REFERENCES alerts(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS pilot_reconciliations (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  production_entry_id UUID NOT NULL,
  metric_name VARCHAR(80) NOT NULL,
  system_value NUMERIC(18,6) NOT NULL,
  manual_value NUMERIC(18,6) NOT NULL,
  variance NUMERIC(18,6) NOT NULL,
  within_tolerance BOOLEAN NOT NULL,
  validator_role VARCHAR(40) NOT NULL,
  validator_name VARCHAR(120) NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_pilot_recon_entry_tenant FOREIGN KEY (company_id, production_entry_id)
    REFERENCES production_entries(company_id, id)
);

-- ── Append-Only Audit Trigger ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION enforce_audit_logs_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; % is prohibited', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION enforce_audit_logs_append_only();

-- ── Strict Tenant RLS Policies (NO app.bypass_rls GUC!) ───────────────────
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'company_settings', 'work_centres', 'machines', 'machine_rates', 'customers',
    'parts', 'customer_prices', 'routing_operations', 'eligible_machines',
    'cycle_time_standards', 'shifts', 'import_batches', 'import_row_errors',
    'production_entries', 'downtime_entries', 'costing_results',
    'unallocated_downtime_losses', 'alerts', 'action_items', 'pilot_reconciliations'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', tbl || '_tenant_isolation', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid) WITH CHECK (company_id = NULLIF(current_setting(''app.current_company_id'', true), '''')::uuid)',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;

-- ── Idempotent Defaults for Existing v1-Created Tables (Gate 5) ──────────
ALTER TABLE companies
  ALTER COLUMN currency SET DEFAULT 'INR',
  ALTER COLUMN timezone SET DEFAULT 'Asia/Kolkata',
  ALTER COLUMN is_demo SET DEFAULT FALSE,
  ALTER COLUMN is_active SET DEFAULT TRUE,
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE company_settings ALTER COLUMN updated_at SET DEFAULT now();
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS failed_login_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
  ALTER COLUMN is_active SET DEFAULT TRUE,
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE refresh_tokens ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE audit_logs ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE work_centres ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE machines ALTER COLUMN is_active SET DEFAULT TRUE;
ALTER TABLE machine_rates ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE customer_prices ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE cycle_time_standards ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE import_batches ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE production_entries ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE downtime_entries ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE costing_results ALTER COLUMN computed_at SET DEFAULT now();
ALTER TABLE unallocated_downtime_losses ALTER COLUMN computed_at SET DEFAULT now();
ALTER TABLE alerts
  ALTER COLUMN first_detected_at SET DEFAULT now(),
  ALTER COLUMN last_material_change_at SET DEFAULT now();
ALTER TABLE action_items ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE pilot_reconciliations ALTER COLUMN checked_at SET DEFAULT now();

-- Roles & least-privilege grants are provisioned exclusively by src/migrate.ts from env vars.
-- Zero literal passwords in SQL.

-- ── Composite Performance Indexes (41 machines x 12 months) ───────────────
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
