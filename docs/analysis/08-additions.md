# 08 — CostForge v2 Common-Sense Additions

> One-line rationale per addition (data fields + shop-floor features). All schema changes go strictly in **new numbered migrations** (`003_additions_and_reasons.sql`); never edit applied migrations.

## Data Fields
- **Machines** (`make`, `model`, `serial_no`, `commissioning_date`, `location_bay`, `controller_type`, `last_pm_date`, `next_pm_date`, `notes`, expanded status `active/maintenance/idle/decommissioned`): tracks physical identity, bay placement, and preventive maintenance schedule — **Migration 003** — Visible to `ALL_ROLES`.
- **Parts** (`drawing_no`, `drawing_revision`, `material_grade`, `hsn_code`, `notes`): links shop floor runs to controlled engineering drawings and GST HSN classification — **Migration 003** — Visible to `ALL_ROLES`.
- **Customers** (`gstin`, `billing_address`, `contact_person`, `phone`, `payment_terms`): required for real B2B manufacturing commercial records — **Migration 003** — Visible to `ADMIN_ROLES` only.
- **Production Entries** (`work_order_no`, `operator_code`, `program_no`, `lot_heat_no`): traceability back to ERP job cards, CNC programs, and raw material heats — **Migration 003** — Visible to `ALL_ROLES`.
- **Downtime Entries** (`started_at`, `ended_at`, `reported_by_name`): optional exact event timestamps and reporter name — **Migration 003** — Visible to `ALL_ROLES`.
- **Users** (`employee_id`, `phone`, `must_change_password`): shop-floor identity and forced password rotation on first login for seeded users — **Migration 003** — `ADMIN_ROLES` manage; user sees own profile.
- **Companies** (`gstin`, `address`, `logo_url`, `financial_year_start_month`, `working_days_json`): Indian FY (April default) and working-day calendar so utilisation isn't distorted — **Migration 003** — `ADMIN_ROLES`.
- **Reason Masters** (`reason_codes` table: `category = downtime_breakdown|downtime_blockage|downtime_other|rejection`, `code`, `label`, `is_active`): tenant-editable dropdown codes for clean Pareto & Advisor grouping — **Migration 003** — `ALL_ROLES` read, `ADMIN_ROLES` write.

## Features
- **Manual single-run production & downtime entry APIs + forms**: lets shift in-charges record entries without spreadsheets using the exact same overlap/capacity/fingerprint validators — No extra migration — `ALL_ROLES`.
- **Master bulk import (CSV/XLSX)**: bulk load 41+ machines, parts, customers, prices, standards without manual typing — No extra migration — `ADMIN_ROLES`.
- **History views (rates, prices, cycle standards)**: shows who changed what and when with effective dates — No extra migration — `ADMIN_ROLES` (rates/prices), `ALL_ROLES` (cycle standards).
- **Completeness checklist ("which machine-shifts have no data")**: detects missing daily uploads before costing runs — No extra migration — `ALL_ROLES`.
- **Data-quality dashboard**: counts `estimated`/`incomplete` runs + masters missing rate/standard/price — No extra migration — `ADMIN_ROLES`.
- **PDF p. 7 Analytics views (`part-wise`, `customer-wise`, `shift-wise`) + period comparison + run drill-down drawer + exact cost waterfall**: answers all 5 management questions — No extra migration — `ADMIN_ROLES`.
- **Quote helper**: estimates minimum selling price for a target margin from actual cost (clearly labelled *estimate only*, formula = `cost ÷ (1 − target_margin)` — **no existing costing formula altered**) — No extra migration — `ADMIN_ROLES`.
- **All 6 AI Advisor detectors + Assign/Verify/Acknowledge/Dismiss UX**: `cycle_time`, `machine_comparison`, `breakdown`, `blockage`, `rejection`, `price_vs_cost` — No extra migration — `ADMIN_ROLES`.
- **Tenant provisioning API** (`POST /platform/companies`): creates tenant, default `company_settings`, roles/admin user for `owner_super_admin` — No extra migration — `owner_super_admin` only.
- **Password change & admin reset**: self-service password change + admin reset setting `must_change_password` — Migration 003 — `ALL_ROLES` (own), `ADMIN_ROLES` (reset).
- **Deployment pack**: compiled JS build (`tsconfig.build.json`), `Dockerfile`, `docker-compose.yml`, backup/restore script — No migration — Ops/DevOps.
