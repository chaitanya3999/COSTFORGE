-- 003_additions_and_reasons.sql
-- Additive shop-floor metadata columns, forced password rotation, and tenant-editable reason_codes master.
-- Never edits applied migrations 001 or 002.

ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS gstin VARCHAR(32),
  ADD COLUMN IF NOT EXISTS address TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS logo_url VARCHAR(500),
  ADD COLUMN IF NOT EXISTS financial_year_start_month INT NOT NULL DEFAULT 4,
  ADD COLUMN IF NOT EXISTS working_days_json JSONB NOT NULL DEFAULT '["mon","tue","wed","thu","fri","sat"]'::jsonb;

ALTER TABLE machines
  ADD COLUMN IF NOT EXISTS make VARCHAR(120),
  ADD COLUMN IF NOT EXISTS model VARCHAR(120),
  ADD COLUMN IF NOT EXISTS serial_no VARCHAR(120),
  ADD COLUMN IF NOT EXISTS commissioning_date DATE,
  ADD COLUMN IF NOT EXISTS location_bay VARCHAR(120),
  ADD COLUMN IF NOT EXISTS controller_type VARCHAR(120),
  ADD COLUMN IF NOT EXISTS last_pm_date DATE,
  ADD COLUMN IF NOT EXISTS next_pm_date DATE,
  ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE parts
  ADD COLUMN IF NOT EXISTS drawing_no VARCHAR(120),
  ADD COLUMN IF NOT EXISTS drawing_revision VARCHAR(32),
  ADD COLUMN IF NOT EXISTS material_grade VARCHAR(120),
  ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(32),
  ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS gstin VARCHAR(32),
  ADD COLUMN IF NOT EXISTS billing_address TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS contact_person VARCHAR(120),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS payment_terms VARCHAR(120),
  ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE production_entries
  ADD COLUMN IF NOT EXISTS work_order_no VARCHAR(80),
  ADD COLUMN IF NOT EXISTS operator_code VARCHAR(64),
  ADD COLUMN IF NOT EXISTS program_no VARCHAR(80),
  ADD COLUMN IF NOT EXISTS lot_heat_no VARCHAR(80);

ALTER TABLE downtime_entries
  ADD COLUMN IF NOT EXISTS started_at TIME,
  ADD COLUMN IF NOT EXISTS ended_at TIME,
  ADD COLUMN IF NOT EXISTS reported_by_name VARCHAR(120);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS employee_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS reason_codes (
  id UUID PRIMARY KEY,
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  category VARCHAR(40) NOT NULL, -- downtime_breakdown | downtime_blockage | downtime_other | rejection
  code VARCHAR(64) NOT NULL,
  label VARCHAR(255) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_reason_codes_company_id UNIQUE (company_id, id),
  CONSTRAINT uq_reason_codes_company_cat_code UNIQUE (company_id, category, code)
);

CREATE INDEX IF NOT EXISTS ix_reason_codes_company_cat ON reason_codes (company_id, category) WHERE deleted_at IS NULL;

-- Strict tenant isolation (FORCE RLS, zero bypass_rls)
ALTER TABLE reason_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE reason_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY reason_codes_tenant_isolation ON reason_codes
  USING (company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid);

-- Least-privilege grants matching 002
GRANT SELECT, INSERT, UPDATE ON reason_codes TO costforge_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON reason_codes TO costforge_platform;
