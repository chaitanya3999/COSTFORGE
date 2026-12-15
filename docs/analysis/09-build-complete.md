# 09 — CostForge v2 Complete Honest Build Checklist

> **Strict rule:** One row per requirement or addition. No grouped rows. No omitted rows.  
> **Statuses:** `MISSING` · `BUILT` · `TESTED-OFFLINE` · `VERIFIED-LIVE-PG` · `NEVER EXECUTED`  
> *(Zero items are marked `VERIFIED-IN-BROWSER` until confirmed by the user.)*

## A. Business Spec Requirements (`Samarth_Industries_Proposed_System_Overview.pdf`)
| Item | Status | File Path | Test File |
|---|---|---|---|
| 41-machine initial scope (9 CNC + 32 VMC) | `VERIFIED-LIVE-PG` | `v1/backend/app/seed.py` | `v2/backend/tests/http_slice1.test.ts` |
| Work centre master (`GET/POST`) | `VERIFIED-LIVE-PG` | `v2/backend/src/routes/masters.ts` | `v2/backend/tests/http_slice1.test.ts` |
| Machine master (`GET/POST/DELETE` soft-delete) | `VERIFIED-LIVE-PG` | `v2/backend/src/routes/masters.ts` | `v2/backend/tests/http_slice1.test.ts` |
| Machine hourly rates (`GET/POST`, `EXCLUDE` overlap `409`) | `VERIFIED-LIVE-PG` | `v2/backend/src/routes/masters.ts` | `v2/backend/tests/http_slice1.test.ts` |
| Machine `includes_downtime_allowance` rate-basis switch | `TESTED-OFFLINE` | `v2/backend/src/costing/engine.ts` | `v2/backend/tests/costing.test.ts` |
| Part master (`GET/POST`) | `TESTED-OFFLINE` | `v2/backend/src/routes/masters.ts` | `v2/frontend/src/__tests__/slice1_screens.test.tsx` |
| Multi-setup routing operations (`GET/POST`) | `BUILT` | `v2/backend/src/routes/masters_extended.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Eligible machines API (`PUT /routings/:id/eligible-machines`) | `BUILT` | `v2/backend/src/routes/masters_extended.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Eligible machines UI checklist in `PartsPage` | `MISSING` | none | none |
| Cycle-time standards (`GET/POST`, versioned) | `BUILT` | `v2/backend/src/routes/masters_extended.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Customer master (`GET/POST`) | `VERIFIED-LIVE-PG` (RBAC) | `v2/backend/src/routes/masters.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Customer selling prices (`GET/POST`, effective dates, GST) | `VERIFIED-LIVE-PG` (RBAC) | `v2/backend/src/routes/masters.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Shift definitions API (`GET/POST /shifts`) | `BUILT` | `v2/backend/src/routes/masters_extended.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Shifts management UI page | `MISSING` | none | none |
| Master edit / deactivate (`PATCH` / soft-delete) for all masters | `MISSING` | only `DELETE /machines/:id` exists | none |
| Production import: template download | `BUILT` | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Production import: preview (CSV + XLSX) | `TESTED-OFFLINE` | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/xlsx_guard.test.ts` |
| Production import: commit (CSV + XLSX) | `NEVER EXECUTED` (live) | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/imports_regression.test.ts` |
| Production import: void batch | `NEVER EXECUTED` (live) | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/imports_regression.test.ts` |
| Production import: correct/replace batch (atomic) | `NEVER EXECUTED` (live) | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/imports_regression.test.ts` |
| Downtime import: template download | `BUILT` | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Downtime import: preview (CSV + XLSX) | `BUILT` | `v2/backend/src/routes/imports.ts` | none |
| Downtime import: commit (CSV + XLSX) | `NEVER EXECUTED` (live) | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/golden_e2e.test.ts` |
| Downtime import: void batch | `BUILT` | `v2/backend/src/routes/imports.ts` | none |
| Downtime import: correct/replace batch | `BUILT` | `v2/backend/src/routes/imports.ts` | none |
| Downtime import: history | `BUILT` | `v2/backend/src/routes/imports.ts` | `v2/backend/tests/registry_generated.test.ts` |
| XLSX zip-bomb & OOXML structure guard | `TESTED-OFFLINE` | `v2/backend/src/imports/xlsx_guard.ts` | `v2/backend/tests/xlsx_guard.test.ts` |
| Reject legacy `.xls` files (`400`) | `BUILT` | `v2/backend/src/routes/imports.ts` | none |
| Pure `BigInt` `Dec` costing engine (zero floats) | `TESTED-OFFLINE` | `v2/backend/src/costing/engine.ts` | `v2/backend/tests/costing.test.ts` |
| Golden two-setup end-to-end test (`golden_e2e.test.ts`) | `NEVER EXECUTED` | `v2/backend/tests/golden_e2e.test.ts` | `v2/backend/tests/golden_e2e.test.ts` |
| `POST /costing/recalculate` | `VERIFIED-LIVE-PG` (RBAC only) | `v2/backend/src/routes/costing.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Dashboard A (direct cost, no downtime) | `VERIFIED-LIVE-PG` (RBAC only) | `v2/backend/src/routes/costing.ts` | `v2/backend/tests/http_slice1.test.ts` |
| Dashboard B (with allocated breakdown & blockage) | `VERIFIED-LIVE-PG` (RBAC only) | `v2/backend/src/routes/costing.ts` | `v2/backend/tests/http_slice1.test.ts` |
| Cost waterfall (exact cycle-variance + rejection bars on Dash A/B) | `TESTED-OFFLINE` (engine) / `MISSING` (JSON bars) | `v2/backend/src/costing/advanced.ts` | `v2/backend/tests/production_gates.test.ts` |
| Explain This Number modal | `BUILT` | `v2/frontend/src/features/costing/CostDashboardPage.tsx` | none |
| Run-level drill-down API (`GET /costing/runs/:id`) | `BUILT` | `v2/backend/src/routes/costing.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Run-level drill-down UI drawer | `MISSING` | none | none |
| Analytics: machine-wise API & table | `BUILT` | `v2/backend/src/routes/costing.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Analytics: part-wise API | `BUILT` | `v2/backend/src/routes/analytics_p2.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Analytics: part-wise UI | `MISSING` | none | none |
| Analytics: customer-wise API | `BUILT` | `v2/backend/src/routes/analytics_p2.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Analytics: customer-wise UI | `MISSING` | none | none |
| Analytics: shift-wise API | `BUILT` | `v2/backend/src/routes/analytics_p2.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Analytics: shift-wise UI | `MISSING` | none | none |
| Full PDF p. 7 filter bar (work centre, machine, shift, part, customer, status) | `MISSING` | none | none |
| Period-over-period comparison | `MISSING` | none | none |
| AI Advisor detector: `cycle_time` | `TESTED-OFFLINE` | `v2/backend/src/routes/advisor.ts` | `v2/backend/tests/advisor_and_imports.test.ts` |
| AI Advisor detector: `machine_comparison` | `MISSING` | none | none |
| AI Advisor detector: `breakdown` | `MISSING` | none | none |
| AI Advisor detector: `blockage` | `MISSING` | none | none |
| AI Advisor detector: `rejection` | `MISSING` | none | none |
| AI Advisor detector: `price_vs_cost` | `MISSING` | none | none |
| AI Advisor: Assign & Verify API | `BUILT` | `v2/backend/src/routes/advisor.ts` | `v2/backend/tests/registry_generated.test.ts` |
| AI Advisor: Assign & Verify UI modals | `MISSING` | none | none |
| Report export CSV (`GET /reports/export`, formula-safe) | `BUILT` | `v2/backend/src/routes/exports_pilot.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Report export XLSX | `MISSING` | none | none |
| Pilot reconciliation API (`GET/POST /pilot/reconciliations`) | `BUILT` | `v2/backend/src/routes/exports_pilot.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Pilot reconciliation UI page | `MISSING` | none | none |
| 3 roles, server-side RBAC, `FORCE RLS`, non-superuser `costforge_app` | `VERIFIED-LIVE-PG` | `v2/backend/sql/migrations/001_schema_and_security.sql` | `v2/backend/tests/integration_rls.test.ts` |
| Append-only `audit_logs` DB trigger | `VERIFIED-LIVE-PG` | `v2/backend/sql/migrations/002_grants_and_least_privilege.sql` | `v2/backend/tests/integration_rls.test.ts` |

## B. Technical Spec & Deployment (`CostForge_Frontend_Technical_Documentation.docx`)
| Item | Status | File Path | Test File |
|---|---|---|---|
| Feature-folder React 19 + TS strict + Router + typed `apiClient` | `TESTED-OFFLINE` | `v2/frontend/src/` | `v2/frontend/src/__tests__/slice1_screens.test.tsx` |
| Light & dark themes, responsive layout, Indian `₹` formatting | `BUILT` | `v2/frontend/src/components/layout/AppLayout.tsx` | none |
| Company Settings page (API + save) | `BUILT` | `v2/frontend/src/features/company-settings/CompanySettingsPage.tsx` | none |
| Company Settings *Pending confirmation* badges (confirmed-by + date) | `MISSING` | none | none |
| Compiled JS build config (`tsconfig.build.json`) | `BUILT` (not run) | `v2/backend/tsconfig.build.json` | none |
| `Dockerfile` | `BUILT` (not run) | `v2/backend/Dockerfile` | none |
| `docker-compose.yml` | `BUILT` (not run) | `v2/docker-compose.yml` | none |
| Backup & restore script | `BUILT` (not run) | `v2/docker/backup.sh` | none |
| Migration `003_additions_and_reasons.sql` | `BUILT` (not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |

## C. Common-Sense Additions (`docs/analysis/08-additions.md`)
| Item | Status | File Path | Test File |
|---|---|---|---|
| Machines extra fields (make/model/serial/bay/controller/PM/notes) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Parts extra fields (drawing no/rev, material, HSN, notes) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Customers extra fields (GSTIN, address, contact, phone, terms) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Runs extra fields (work order, operator, program, lot/heat) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Downtime extra fields (started_at, ended_at, reported_by) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Users extra fields (employee_id, phone, must_change_password) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Company extra fields (GSTIN, address, logo, FY start, working days) | `BUILT` (migration `003` not applied) | `v2/backend/sql/migrations/003_additions_and_reasons.sql` | none |
| Reason masters API (`GET/POST /reasons`) | `BUILT` (migration `003` not applied) | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/p1_p2_live.test.ts` |
| Reason masters UI | `MISSING` | none | none |
| Manual single-run production entry API | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/p1_p2_live.test.ts` |
| Manual single-run production entry UI form | `MISSING` | none | none |
| Manual downtime entry API | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/p1_p2_live.test.ts` |
| Manual downtime entry UI form | `MISSING` | none | none |
| Bulk master import (machines, parts, customers, prices, standards) | `MISSING` | none | none |
| History views (rate history, price history, standard history UI) | `MISSING` | none | none |
| Import UX (downloadable error CSV, import detail page) | `MISSING` | none | none |
| Shift completeness checklist API (`GET /data-quality/completeness`) | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Shift completeness checklist UI | `MISSING` | none | none |
| Data-quality dashboard API (`GET /data-quality/summary`) | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Data-quality dashboard UI | `MISSING` | none | none |
| Tables: search, sort, column filters, URL sync, saved views, print | `MISSING` | none | none |
| Charts: trends, utilisation heatmap, top loss parts, customer rank | `MISSING` | none | none |
| Downtime & rejection Pareto API (`GET /analytics/pareto`) | `BUILT` | `v2/backend/src/routes/analytics_p2.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Downtime & rejection Pareto UI | `MISSING` | none | none |
| Quote helper API (`GET /analytics/quote-helper`) | `BUILT` | `v2/backend/src/routes/analytics_p2.ts` | `v2/backend/tests/registry_generated.test.ts` |
| Quote helper UI | `MISSING` | none | none |
| Alerts UX (bell, ack/snooze/dismiss, comments, overdue, digest) | `MISSING` | none | none |
| Pilot baseline vs pilot KPI comparison + validator checklist | `MISSING` | none | none |
| Audit page filters (user, action, entity, date), export, diff view | `MISSING` | none | none |
| Tenant provisioning API (`POST /platform/companies`) | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | none |
| Onboarding checklist + demo-data toggle | `MISSING` | none | none |
| Password change & admin reset APIs | `BUILT` | `v2/backend/src/routes/p1_additions.ts` | `v2/backend/tests/p1_p2_live.test.ts` |
| Forced password change on first login of seeded users | `MISSING` | none | none |
| Session list/revoke, idle timeout, optional TOTP 2FA | `MISSING` | none | none |
| Optimistic locking (`version` column check on master PATCH) | `MISSING` | column in `003`, PATCH check missing | none |
| Idempotency key on import commit | `MISSING` | none | none |
| UX extras (skeletons, error boundaries, toasts, confirm dialogs, tooltips, Help, i18n) | `MISSING` | none | none |
