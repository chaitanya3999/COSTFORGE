# CostForge v2 — Senior Engineer Code Review Guide

Welcome! This guide maps the key architectural decisions, security boundaries, and exact files to inspect during review. All known gaps are listed honestly at the bottom.

---

## 1. Suggested Reading Order (15–20 min)

1. **Costing engine (pure, zero floats, unit-tested):**
   - `v2/backend/src/costing/decimal.ts` — exact `BigInt` fixed-point arithmetic (`10^12` scale).
   - `v2/backend/src/costing/engine.ts` — golden two-setup formula, effective-dated rate/standard precedence, GST normalization, downtime conservation (`INV-01`–`INV-07`).
   - `v2/backend/src/costing/advanced.ts` — largest-remainder allocation, yield-chained saleable cost (`₹27.41`), capacity reconciliation, exact cost waterfall.
   - `docs/conformance/costing-fixtures.json` — shared fixture suite consumed by **both** `v1` (Python) and `v2` (Node).

2. **Database, Migrations & Multi-Tenant Security:**
   - `v2/backend/sql/migrations/001_schema_and_security.sql` — composite tenant FKs `(company_id, id)`, `EXCLUDE USING gist` date-range constraints, `NULLS NOT DISTINCT` downtime uniqueness, append-only `audit_logs` trigger, `FORCE RLS`.
   - `v2/backend/sql/migrations/002_grants_and_least_privilege.sql` — least-privilege 3-role split (`migrator`, `costforge_app`, `costforge_platform`).
   - `v2/backend/sql/migrations/003_additions_and_reasons.sql` — additive shop-floor fields & `reason_codes` table (`FORCE RLS`).
   - `v2/backend/sql/migrations/004_v1_compat_defaults.sql` — DB-side `DEFAULT`s for `v1`-migrated DBs.
   - `v2/backend/src/migrate.ts` — `pg_advisory_lock(7429103)`, per-file transaction, SHA-256 checksum drift refusal, guarded `--rebaseline`.
   - `v2/backend/src/db.ts` — separate `appPool` (`costforge_app`) and `platformPool` (`costforge_platform`); **zero `app.bypass_rls` GUC**.

3. **Auth, RBAC, CSRF & Route Registry:**
   - `v2/backend/src/config.ts` — `validateProductionSafety()` refuses default/short secrets, `COOKIE_SECURE=false`, identical app/platform URLs, and default DB passwords in `NODE_ENV=production`.
   - `v2/backend/src/auth/security.ts` & `rbac.ts` — Argon2id, 15m JWT, rotating SHA-256 refresh cookie, sliding-window rate limiter, per-request `is_active` check.
   - `v2/backend/src/http/csrf.ts` — strict Origin check on `/auth/refresh`.
   - `v2/backend/src/http/registry.ts` — `registerRoute()` enforces Zod schemas, allowlist response metadata, explicit role list, and generates `/openapi.json`.
   - `v2/backend/tests/all_routes_registered.test.ts` — fails CI if any mounted Express route bypasses `registerRoute()`.

4. **Ingestion, Analytics & Admin CRUD:**
   - `v2/backend/src/imports/xlsx_guard.ts` — pure zero-dependency ZIP-bomb & OOXML structure validator executed **before** `read-excel-file`.
   - `v2/backend/src/imports/validator.ts` — CSV formula-injection guard, Indian date parser (rejects ambiguous `MM/DD/YYYY`), SHA-256 duplicate fingerprint, overlap & shift-capacity helpers (incl. overnight wrap).
   - `v2/backend/src/routes/imports.ts` — preview/commit/void/correct (atomic void+replace), history, zero financial fields returned.
   - `v2/backend/src/routes/costing.ts` — `POST /costing/recalculate`, `GET /costing/runs/:id`, `buildFullDashboard()` (final routing op only for revenue/profit — zero double counting).
   - `v2/backend/src/routes/admin_crud.ts` — user role edits, activate/deactivate (revokes refresh tokens), soft-delete, company/machine/work-centre/shift edits.

5. **Frontend (`v2/frontend/src/`):**
   - `services/apiClient.ts` — in-memory access JWT (never `localStorage`), HttpOnly refresh cookie, explicit `X-Company-Id` header for Super Admin.
   - `components/layout/AppLayout.tsx` — role-filtered navigation, Super Admin Company Switcher, Change Password modal, light/dark theme toggle.
   - `features/admin/TeamPage.tsx` — edit role, activate/deactivate, reset password, soft-delete.
   - `features/costing/CostDashboardPage.tsx` — Dashboards A/B, presets, cycle-time chart, cost drivers, Explain modal, formula-safe CSV export.

---

## 2. Key Known Gaps (Honest Checklist Before Production)

Full row-by-row status lives in [`docs/analysis/09-build-complete.md`](analysis/09-build-complete.md):

- **AI Advisor detectors:** 1 of 6 (`cycle_time`) wired into `POST /alerts/detect`; remaining 5 (`machine_comparison`, `breakdown`, `blockage`, `rejection`, `price_vs_cost`) + Assign/Verify UI modals are planned next.
- **UI screens whose APIs already exist:** Part/Customer/Shift-wise analytics tabs, Pareto charts, Quote Helper, Run drill-down drawer, Pilot Reconciliation UI, Data-Quality dashboard, manual entry forms, Import `/correct` UI button, Eligible-Machines checklist in `PartsPage`.
- **Operations & verification:** Manual browser walkthrough (`docs/testing/browser-walkthrough.md`), Playwright E2E, `41 machines × 12 months` benchmark, `docker compose` build & restore drill, and first green GitHub Actions `v2-ci.yml` run after pushing the latest commit.
- **Data hygiene note:** `v2/backend/tests/p1_p2_live.test.ts` and `imports_regression.test.ts` should be pointed at a dedicated `costforge_test` database (not dev `costforge`) in local runs; CI already uses an isolated `costforge_test` service container.
