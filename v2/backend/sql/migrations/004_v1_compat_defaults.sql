-- 004_v1_compat_defaults.sql
-- Ensures DB-side DEFAULTs exist on databases originally migrated by v1 Alembic.
-- Purely additive ALTER COLUMN ... SET DEFAULT; never edits applied migrations 001-003.

ALTER TABLE work_centres
  ALTER COLUMN is_active SET DEFAULT TRUE;

ALTER TABLE machines
  ALTER COLUMN is_active SET DEFAULT TRUE;

ALTER TABLE machine_rates
  ALTER COLUMN rate_inclusions_note SET DEFAULT '',
  ALTER COLUMN includes_downtime_allowance SET DEFAULT FALSE;

ALTER TABLE shifts
  ALTER COLUMN is_active SET DEFAULT TRUE,
  ALTER COLUMN break_minutes SET DEFAULT 0;

ALTER TABLE customers
  ALTER COLUMN is_active SET DEFAULT TRUE;

ALTER TABLE parts
  ALTER COLUMN is_active SET DEFAULT TRUE,
  ALTER COLUMN unit_of_measure SET DEFAULT 'pcs';

ALTER TABLE customer_prices
  ALTER COLUMN notes SET DEFAULT '',
  ALTER COLUMN unit_of_measure SET DEFAULT 'pcs',
  ALTER COLUMN tax_treatment SET DEFAULT 'exclusive_of_gst',
  ALTER COLUMN gst_rate_pct SET DEFAULT 0;

ALTER TABLE routing_operations
  ALTER COLUMN is_active SET DEFAULT TRUE,
  ALTER COLUMN revision SET DEFAULT 1;

ALTER TABLE cycle_time_standards
  ALTER COLUMN reason SET DEFAULT '',
  ALTER COLUMN revision SET DEFAULT 1;

ALTER TABLE eligible_machines
  ALTER COLUMN is_preferred SET DEFAULT FALSE;

ALTER TABLE company_settings
  ALTER COLUMN price_tax_treatment SET DEFAULT 'exclusive_of_gst',
  ALTER COLUMN default_price_uom SET DEFAULT 'pcs',
  ALTER COLUMN productive_time_mode SET DEFAULT 'require_verified_else_estimated',
  ALTER COLUMN quality_cost_treatment SET DEFAULT 'accepted_only_no_scrap_credit',
  ALTER COLUMN rework_treatment SET DEFAULT 'exclude_from_accepted',
  ALTER COLUMN downtime_allocation_method SET DEFAULT 'proportional_productive_minutes',
  ALTER COLUMN other_downtime_policy SET DEFAULT 'track_separately_exclude_from_allocation',
  ALTER COLUMN unallocated_downtime_policy SET DEFAULT 'show_separately_as_unallocated_loss',
  ALTER COLUMN rounding_mode SET DEFAULT 'ROUND_HALF_UP',
  ALTER COLUMN currency_decimal_places SET DEFAULT 2;
