# 03 — Target Architecture, Domain Model & Delivery Plan (Revised)

> **Phase 0 Deliverable — Mandatory Deep Study (Rev 2)**  
> Defines the production-grade multi-tenant B2B SaaS architecture for **CostForge**, incorporating all Phase 0 review requirements, [04-costing-specification.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md), and [05-import-template-spec.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/05-import-template-spec.md).

---

## 1. High-Level Architecture

```mermaid
flowchart LR
    U["Browser (React 19 + TS Strict + Tailwind v4)"] -->|HTTPS / Bearer Access JWT + HttpOnly Refresh Cookie| API["FastAPI Backend (Python 3.12, Pydantic v2, OpenAPI)"]
    API --> AUTH["Auth (argon2-cffi, rate limit, is_active), RBAC & Tenant Context"]
    AUTH --> SVC["Domain Services + Redaction Layer"]
    SVC --> COST["Pure Costing Engine (Decimal, seconds, no floats)"]
    SVC --> IMP["Import Validator (magic bytes, zip-bomb guard, preview/void/correct)"]
    SVC --> ADV["Advisor Rule Engine (deterministic, dedupe, numeric output check)"]
    ADV --> LLM["LLMProvider (Mock/Template default | Gemini opt-in per tenant)"]
    SVC --> AUD["Append-Only AuditLog (DB trigger enforced)"]
    SVC --> DB["PostgreSQL 16 (RLS + Composite FKs + btree_gist EXCLUDE)"]
```

---

## 2. Technology Choices & Justifications

| Layer | Choice | Justification |
|---|---|---|
| **Frontend** | React 19 + TypeScript (`strict: true`, zero `any`) + Vite + Tailwind CSS v4 + React Router v7 + Lucide React + Recharts | Matches DOCX §3 & §9 baseline; accessible, responsive, light/dark themes. |
| **Frontend Testing** | Vitest + React Testing Library + jsdom | Fast component/feature tests; includes response-formatting & redaction UI checks. |
| **Backend** | Python 3.12 + FastAPI + Pydantic v2 | Native `Decimal` arithmetic, OpenAPI 3.1 (`/docs`, `/openapi.json`), dependency-injected RBAC & tenant scoping. |
| **Database** | **PostgreSQL 16 only** (dev, CI, tests, prod — **no SQLite**) | Required for exact `NUMERIC(18,6)` Decimal fidelity, `btree_gist` `EXCLUDE` constraints for non-overlapping effective dates, `UNIQUE ... NULLS NOT DISTINCT` on downtime keys, composite FKs `(company_id, id)`, and **Row-Level Security (RLS)**. |
| **ORM & Migrations** | SQLAlchemy 2.0 + Alembic | Explicit PostgreSQL DDL for RLS policies, triggers, `EXCLUDE` constraints, partial unique indexes. |
| **Auth & Hashing** | **`argon2-cffi`** (replaces `passlib`) + **PyJWT** | Modern memory-hard password hashing; zero deprecated `passlib` dependency. |
| **Import Parsing** | `openpyxl` + `xlrd` + stdlib `csv` + `zipfile` structural validator | Magic-byte, OOXML entry, zip-bomb, compression-ratio, and row-limit verification. |
| **LLM Integration** | `LLMProvider` ABC (`TemplateMockProvider` default + `GeminiLLMProvider`) | Per-tenant `external_llm_enabled` opt-in (default `false`); server-side `LLM_API_KEY` only; strict numeric output validator. |
| **CI, Audit & Ops** | GitHub Actions CI + `ruff` + `mypy` + `pytest` + `eslint` + `tsc` + `npm audit` + `pip-audit` + Docker Compose | Automated quality gates, dependency auditing, `/health` & `/ready` probes, structured JSON logs, `pg_dump` backup script/guide. |

---

## 3. PostgreSQL Defence-in-Depth & Integrity Constraints

1. **Composite Tenant Foreign Keys:** Every tenant-owned table has a unique constraint on `(company_id, id)` and references parent tenant tables via `FOREIGN KEY (company_id, parent_id) REFERENCES parent (company_id, id)`. This makes cross-tenant foreign-key linking **impossible at the DB level**.
2. **Row-Level Security (RLS):** Enabled and `FORCE ROW LEVEL SECURITY` on every tenant-owned table using `company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid`. FastAPI sets `SET LOCAL app.current_company_id` per transaction (explicit audited bypass only for platform `owner_super_admin` routes).
3. **Non-Overlapping Effective Dates (`btree_gist`):**  
   `EXCLUDE USING gist (company_id WITH =, machine_id WITH =, daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&)`  
   Applied to `machine_rates`, `customer_prices`, `routing_operations`, and `cycle_time_standards` (keyed appropriately, with `COALESCE(machine_id, '00000000-0000-0000-0000-000000000000'::uuid)` for operation defaults).
4. **Downtime Unique Key (`NULLS NOT DISTINCT`):**  
   `CREATE UNIQUE INDEX uq_downtime_active ON downtime_entries (company_id, production_date, shift_id, machine_id, category, reason_code) NULLS NOT DISTINCT WHERE voided_at IS NULL;`
5. **Production Duplicate Fingerprint:**  
   `CREATE UNIQUE INDEX uq_prod_fingerprint_active ON production_entries (company_id, row_fingerprint) WHERE voided_at IS NULL;`
6. **DB-Enforced Append-Only `audit_logs`:** PostgreSQL `BEFORE UPDATE OR DELETE ON audit_logs` trigger raises an exception (`'audit_logs is append-only'`), plus application DB user has `INSERT, SELECT` only on `audit_logs`.
7. **Soft-Delete Only for Referenced Masters:** `machines`, `work_centres`, `customers`, `parts`, `routing_operations`, `shifts`, `users` use `is_active = false` / `deleted_at` and never hard-delete once referenced.

---

## 4. Domain Model Summary

All monetary/rate/intermediate numeric columns use **`NUMERIC(18,6)`**; display rounding to `2` dp (*assumed*, configurable) happens once at API presentation/export. Every tenant table carries `company_id` + composite FK `(company_id, id)`.

| Table | Notable Columns / Changes in Rev 2 |
|---|---|
| `companies` | `id`, `code`, `legal_name`, `currency` (`INR`), `timezone` (`Asia/Kolkata`), `is_demo`, `is_active`, `created_at` |
| `company_settings` | `company_id` (PK), `price_tax_treatment`, `default_price_uom`, `productive_time_mode`, `quality_cost_treatment`, `rework_treatment`, `downtime_allocation_method`, `other_downtime_policy`, `unallocated_downtime_policy`, `rounding_mode`, `currency_decimal_places`, `unit_cost_decimal_places`, `qty_reconciliation_mode`, `import_commit_mode`, `backdated_recalc_mode`, `include_material_cost`, `external_llm_enabled` (default `false`), `alert_thresholds_json`, `pilot_validators_json`, `confirmation_status_json`, `updated_at` *(no duplicate `rate_basis` here — single source of truth is `machine_rates`)* |
| `roles`, `permissions`, `role_permissions` | Three roles: `owner_super_admin`, `company_admin`, `production_user` |
| `users` | `id`, `company_id` (nullable only for Super Admin), `email`, `name`, `password_hash` (Argon2id), `role_id`, `is_active`, `last_login_at`, `deleted_at` |
| `refresh_tokens` | `id`, `user_id`, `token_hash` (SHA-256), `expires_at`, `revoked_at`, `replaced_by_id`, `created_at` (enables refresh rotation & instant revocation) |
| `work_centres` | Configurable machine types (`CNC`, `VMC`, `PDC`, `SPM`, …); soft-delete |
| `machines` | `company_id`, `work_centre_id`, `code`, `name`, `status`, `active_from`, `active_to`, `is_active`, `deleted_at` |
| `machine_rates` | `hourly_rate NUMERIC(18,6)`, `effective_from`, `effective_to`, **`includes_downtime_allowance bool`** *(single source of truth for rate_basis)*, `rate_inclusions_note`; `EXCLUDE` constraint |
| `customers`, `parts` | Normalized masters; soft-delete |
| `customer_prices` | `selling_price NUMERIC(18,6)`, `unit_of_measure`, `tax_treatment`, `gst_rate_pct`, `effective_from`, `effective_to`; `EXCLUDE` constraint |
| `routing_operations` | **Versioned** with `effective_from`, `effective_to`, `revision`, `sequence`, `setup_code`, `setup_name`, `work_centre_id`, `is_active`; `EXCLUDE` constraint |
| `eligible_machines` | Composite FK to `routing_operations` & `machines`, `is_preferred` |
| `cycle_time_standards` | `routing_operation_id`, `machine_id` (nullable = default), `standard_cycle_seconds INT`, `revision`, `effective_from`, `effective_to`; `EXCLUDE` constraint; lookup precedence: machine override > default |
| `shifts` | `code`, `name`, `start_time`, `end_time`, `break_minutes`, `nominal_minutes`, `is_active` (supports overnight shifts: `production_date` = shift-start date) |
| `import_batches` | `import_type`, `file_name`, `file_hash`, `file_size_bytes`, `status` (`previewed`/`committed`/`voided`/`failed`), `total_rows`, `valid_rows`, `error_rows`, `duplicate_rows`, `commit_mode`, `replaces_batch_id`, `voided_at`, `voided_by`, `void_reason`, `uploaded_by` |
| `import_row_errors` | `batch_id`, `row_number`, `column_name`, `severity`, `code`, `message`, `raw_row_json` |
| `production_entries` | `import_batch_id`, `production_date`, `shift_id`, `machine_id`, `part_id`, `routing_operation_id`, `run_start`, `run_end`, `elapsed_seconds`, `productive_seconds`, `productive_time_source`, `setup_changeover_seconds`, `total_produced_qty`, `accepted_qty`, `rejected_qty`, `rework_qty`, `rejection_reason`, `scrap_value`, `tool_changes`, `material_cost`, `operator_note`, `row_fingerprint`, **`voided_at`** |
| `downtime_entries` | `import_batch_id`, `production_date`, `shift_id`, `machine_id`, `category` (`breakdown`/`blockage`/`other`), `duration_minutes`, `reason_code`, `reason_description`, **`voided_at`**; `UNIQUE ... NULLS NOT DISTINCT` partial index |
| `costing_results` | **Setup-level costs ONLY (no `revenue`, `profit_loss`, or `margin`!)**; `production_entry_id`, `costing_method`, `engine_version`, `machine_rate_id`, `cycle_standard_id`, `hourly_rate_used`, `standard_cycle_sec`, `actual_cycle_sec`, `cycle_variance_sec`, `cycle_variance_pct`, `standard_cost_per_piece`, `actual_direct_cost_per_piece`, `batch_direct_cost`, `allocated_breakdown_cost`, `allocated_blockage_cost`, `allocated_other_cost`, `allocated_downtime_total`, `batch_total_cost`, `data_quality`, `quality_notes_json`, **`settings_snapshot_json`**, **`is_stale bool`**, **`superseded_at`**, `computed_at` |
| `unallocated_downtime_losses` | `company_id`, `production_date`, `shift_id`, `machine_id`, `category`, `duration_minutes`, `hourly_rate_used`, `unallocated_cost NUMERIC(18,6)`, `reason`, `superseded_at`, `computed_at` |
| `alerts` | Deduplicated `fingerprint`, `category`, `severity`, `confirmed_finding`, `hypotheses_json`, `recommended_actions_json`, `estimated_opportunity_note`, `source_metrics_json`, `llm_provider`, `llm_validation_status` (`verified`/`fallback_template`/`disabled`), `is_price_sensitive`, `status`, `first_detected_at`, `last_material_change_at`, `occurrence_count` |
| `action_items` | `alert_id`, `owner_user_id`, `due_date`, `status`, `baseline_snapshot_json`, `verification_snapshot_json`, `verification_notes`, `verified_by`, `verified_at` |
| `audit_logs` | **Append-only (DB trigger + restricted grants)**; `company_id`, `actor_user_id`, `actor_email`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_json`, `after_json`, `request_id`, `created_at` |
| `pilot_reconciliations` | `production_entry_id`, `metric_name`, `system_value`, `manual_value`, `variance`, `within_tolerance`, `validator_role`, `validator_name`, `notes`, `checked_at` |

---

## 5. Authentication, Token Storage & Redaction

1. **Password Hashing:** `argon2-cffi` (Argon2id with default strong parameters).
2. **Access + Refresh Tokens:**
   - **Access token:** Short-lived JWT (`15 min`, HS256 with `JWT_SECRET_KEY`), stored **only in memory** on the frontend (never `localStorage`).
   - **Refresh token:** Cryptographically random opaque token (`7 days`), stored in an **`HttpOnly; Secure; SameSite=Lax`** cookie scoped to `/api/v1/auth/refresh`, with SHA-256 hash stored in `refresh_tokens`. Rotated on every refresh; replay revokes the token family.
   - **Per-request `is_active` check:** Every authenticated request verifies `user.is_active == True AND user.deleted_at IS NULL` from PostgreSQL (fast PK lookup) so deactivated users are locked out immediately.
3. **Login Rate Limiting:** Sliding-window limiter on `POST /api/v1/auth/login` (e.g., max `5` attempts/minute per `(IP, email)` and `20`/min per IP; *assumed defaults*, returns HTTP `429`).
4. **Production-User Redaction (Server-Side):**
   - Separate Pydantic response schemas for `production_user` where financial endpoints return HTTP `403` and shared endpoints **strip**:
     - `hourly_rate` / `machine_rates`
     - `selling_price` / `customer_prices` / `revenue` / `profit_loss` / `machine_cost_margin_pct`
     - `estimated_opportunity_note` and any financial keys in `source_metrics_json` on alerts
     - any costing data in import `preview`/`commit`/`history` responses
   - Enforced and verified by `test_production_user_no_financial_fields_anywhere` (recursive key scan across every allowed endpoint).

---

## 6. AI Advisor Security & Output Validation

1. **Per-tenant opt-in:** `company_settings.external_llm_enabled` defaults to **`false`**. When `false`, the Advisor uses the deterministic structured template generator (`TemplateMockProvider`) — zero data leaves the server.
2. **Prompt-injection defence:** Free-text fields (`rejection_reason`, `reason_description`, `operator_note`) are strictly length-capped, stripped of control characters, enclosed in explicit untrusted-data delimiters inside the LLM user message, and the system prompt explicitly forbids following instructions inside data fields.
3. **Numeric output validation:** Every number extracted from an LLM response is verified against the exact verified set of numbers in `source_metrics_json` (within rounding tolerance). If any hallucinated/unmatched number appears, the response is **rejected** and falls back to the deterministic template (`llm_validation_status = 'fallback_template'`), logged for audit.

---

## 7. API Conventions, Back-Dated Recalculation & Operations

- **Pagination & Sorting:** All list endpoints accept `page` (1-based, default `1`), `page_size` (default `25`, max `200`), `sort` (allowlisted field + `:asc`/`:desc`), and return `{ "items": [...], "total": int, "page": int, "page_size": int, "total_pages": int }`.
- **"Explain This Number" Panel:** Every KPI card and table cost cell links to a breakdown drawer showing exact formula, input values, units, effective rate/standard/price IDs, settings snapshot, data-quality label, and reporting period.
- **Back-dated master edits:** Editing/inserting a `machine_rate`, `customer_price`, `routing_operation`, or `cycle_time_standard` with an `effective_from` in the past follows `company_settings.backdated_recalc_mode` (*assumed default: `mark_stale_and_prompt_recalc`*), marking affected `costing_results.is_stale = true`, prompting Admin to recalculate, keeping old rows as `superseded_at`, and logging in `audit_logs`.
- **Observability & Backups:**
  - `/api/v1/health` (liveness) and `/api/v1/ready` (PostgreSQL ping).
  - Structured JSON logs with `request_id`, user/company IDs (never passwords/tokens/prices).
  - `docker/backup.sh` documented `pg_dump` backup & restore procedure in `README.md`.
- **CI Pipeline (`.github/workflows/ci.yml`):** PostgreSQL 16 service container → Alembic migrate → `ruff` → `mypy` → `pytest` → `pip-audit` → Frontend `tsc --noEmit` → `eslint` → `vitest` → `npm run build` → `npm audit`.

---

## 8. Revised Delivery Plan (Pure Engine First + Split Phase 1)

| Phase | Scope | Verification Gate |
|---|---|---|
| **Phase 0** | Deep study & spec pack (`00`–`05`) | User approval *(current gate)* |
| **Phase 1 (Core Engine First)** | Pure `Decimal` costing engine (`rounding.py`, `types.py`, `engine.py`, zero ORM/DB deps) + **Golden Test Vector** + all options in `04-costing-specification.md` + all 8 invariants (`INV-01`–`INV-08`) | `pytest backend/tests/test_costing_engine.py` passes 100% |
| **Phase 1a** | Repo scaffold, Docker Compose (PostgreSQL 16), Alembic baseline (composite FKs, RLS, `btree_gist` `EXCLUDE`, `NULLS NOT DISTINCT`, append-only `audit_logs` trigger), Auth (`argon2-cffi`, refresh rotation, `is_active` check, login rate limit), RBAC, CI pipeline, seed demo tenant (9 CNC + 32 VMC = 41 machines) | Migrations, RLS, auth, append-only audit, CI checks pass |
| **Phase 1b** | Master data APIs & UI (work centres, machines, effective-dated rates with `includes_downtime_allowance`, customers, effective-dated prices, parts, versioned routings, eligible machines, cycle standards with override precedence, shifts, users, soft-delete, company settings with Pending confirmation badges) | Master CRUD, `EXCLUDE` overlap rejection, soft-delete, RBAC, UI component tests |
| **Phase 1c** | Import pipeline (`production` & `downtime` templates, magic-byte + OOXML + zip-bomb + row limits, preview, overlap/capacity checks, duplicate fingerprint, void/correct-batch flow, import history, `production_user` redaction) | All import tests + `test_production_user_no_financial_fields_anywhere` |
| **Phase 2** | Costing DB integration service (`service.py`), `unallocated_downtime_losses`, `settings_snapshot_json`, back-dated recalculation policy | Integration tests on PostgreSQL verifying `INV-01`–`INV-08` end to end |
| **Phase 3** | Dashboards A & B (URL-synced filters, "Explain this number" panel, **machine-cost margin**, machine utilisation), Machine/Part/Customer/Shift drill-downs, comparisons, MQ1–MQ5, audited CSV/XLSX exports (with CSV formula-injection guard) | Contract tests, dashboard reconciliation, browser verification (light & dark) |
| **Phase 4** | AI Improvement Advisor (deterministic 6-area rule engine, deduplication, untrusted-text hardening, numeric output validator, per-tenant LLM opt-in, Assign → Verify workflow with before/after shift trends) | Advisor tests, prompt-injection & hallucinated-number fallback tests |
| **Phase 5** | Pilot & validation tooling (reconciliation vs. manual Finance/Production values, validator sign-off checklist), full E2E workflow, dependency audits, final line-by-line audit (`06-final-audit.md`) | Full CI green, live E2E browser walkthrough, final REQ coverage report |
