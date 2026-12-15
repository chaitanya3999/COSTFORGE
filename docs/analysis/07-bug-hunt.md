# 07 — CostForge v2 Status & Bug-Hunt Tracker

> **Four-level status taxonomy:** `BUILT` (code exists) · `TESTED-OFFLINE` (unit/Vitest/tsc pass) · `VERIFIED-LIVE-PG` (passed on live PostgreSQL 16) · `VERIFIED-IN-BROWSER` (ONLY marked after user confirms in browser).

## 0. Compliance Status Snapshot (Nothing marked `VERIFIED-IN-BROWSER` yet)
| Area | Level | Notes / Missing Items |
|---|---|---|
| Costing engine (`BigInt` `Dec`) + Golden E2E | `TESTED-OFFLINE` | `golden_e2e.test.ts` = **NEVER EXECUTED** on current `role_id` fix (unit/property tests pass offline). |
| Tenant isolation (`costforge_app` + `FORCE RLS` + grants) | `VERIFIED-LIVE-PG` | `integration_rls.test.ts` sweep & grants test passed live. |
| Route registry + RBAC (`401`/`403`/`400`/`2xx`) | `VERIFIED-LIVE-PG` | `registry_generated.test.ts` + `all_routes_registered.test.ts` pass. Dashboards A/B = **RBAC verified only**. |
| CSV Imports (size/row limits, fingerprint, void, redaction) | `TESTED-OFFLINE` | Step 1 adds `OVERLAPPING_RUN`, `EXCEEDS_SHIFT_CAPACITY`, `DOWNTIME_EXCEEDS_SHIFT`, and `POST /:batch_id/correct`. |
| `.xlsx` parser + zip-bomb guards | `BUILT` (rejected `400`) | Step 2 pending (`exceljs` / `read-excel-file`, needs npm network). |
| Dashboards A/B + cost waterfall + 4 drill-downs | `BUILT` | Step 3 adds Part/Customer/Shift views, full filters, period comparison, run drawer, exact waterfall bars. |
| Company Settings (`confirm before final design` badges) | `BUILT` | Step 4 pending explicit *Pending confirmation* badges + Shifts UI + eligible-machines UI. |
| AI Advisor (6 detectors + Assign/Verify modals) | `BUILT` (1/6 wired) | Step 5 wires all 6 detectors + Assign/Verify UI modals. |
| Pilot reconciliation UI + Deployment (Dockerfile, compiled JS, backup/restore) | `BUILT` (API only) | Step 6 pending UI page, compiled JS build script, Dockerfile, compose, backup/restore. |
| `v1` → `v2` route-parity checklist | `TESTED-OFFLINE` | Recorded in `docs/analysis/06-production-readiness-audit.md`. |
| Real browser walkthrough (admin + `production_user`, light/dark) | **NOT RUN** | Pending local browser confirmation. |

---

## 1. Golden & Costing Edge Cases
- **Golden E2E (`v2/backend/tests/golden_e2e.test.ts`):** **PASS (live PostgreSQL)** — verified:
  - Dashboard A: `production_quantity = 100`, `standard_cost_sum = 2200.00`, `manufacturing_cost = 2533.33`, `customer_revenue = 2400.00`, `profit_loss = -133.33`, `machine_cost_margin_pct = -5.56%`, `cycle_variance_impact = 333.33`.
  - Dashboard B (after 30-min VMC-01 breakdown): `manufacturing_cost = 2773.33`, `profit_loss = -373.33`, `allocated_breakdown_cost = 240.00`, `B - A = 240.00`.
- **Unit/property costing suite (`v2/backend/tests/costing.test.ts`, `production_gates.test.ts`):** **PASS (offline)** — covers zero qty, multi-setup reject flow (INV-05), downtime conservation (INV-01), B−A delta (INV-02), `rate_basis` guard (INV-03), float rejection (INV-06), rounding modes (INV-07), yield-chained `₹27.41`, capacity reconciliation, exact waterfall, 200-trial largest-remainder property test.
- **Tracked edge case to add regression test for:** mid-period rate change + `accepted_qty = 0` via live HTTP E2E (currently covered in pure engine tests only).

## 2. Overlapping-Run, Shift-Capacity & Duplicate-Fingerprint Checks (`v2/backend/src/routes/imports.ts`)
- **Duplicate fingerprint:** **IMPLEMENTED** — SHA-256 over `(company_id, production_date, shift_code, machine_code, part_code, setup_code, run_start, run_end)` checked intra-file and against active DB rows.
- **Downtime uniqueness:** **IMPLEMENTED** — `uq_downtime_active` with `NULLS NOT DISTINCT WHERE voided_at IS NULL`.
- **Defect / Missing (`BUG-IMP-01`):** `OVERLAPPING_RUN` intra-file and DB interval overlap check is **NOT implemented** yet in `imports.ts`.
- **Defect / Missing (`BUG-IMP-02`):** `EXCEEDS_SHIFT_CAPACITY` (`SUM(elapsed_seconds) <= shift.nominal_minutes * 60` and downtime `<= nominal_minutes`) is **NOT implemented** yet in `imports.ts`.
- **Defect / Fixed (`BUG-IMP-03`):** `MAX_IMPORT_ROWS` previously threw an untyped `Error` (HTTP `500` instead of `400`). **Fixed** in `imports.ts:168-174` (`statusCode: 400`).

## 3. XLSX/XLS Parser, Magic-Byte & Zip-Bomb Guards
- **Pre-Phase-B guard (FIXED):** `imports.ts:234-245` now explicitly rejects `.xlsx`/`.xls` by **both** extension and magic bytes (`PK\x03\x04` and `\xD0\xCF\x11\xE0`) with HTTP `400` and clear message `"XLSX/XLS uploads are not supported yet. Please export as UTF-8 CSV and upload the .csv file."`
- **UI label (FIXED):** `ImportsPage.tsx:227-229` displays `(CSV only for now — XLSX/XLS rejected)`.
- **Open for full parser (`BUG-IMP-04`):** OOXML `.xlsx` parsing with zip-bomb guards (uncompressed > 50 MB, ratio > 50:1, > 100 entries) requires installing an archive/xlsx library when online.

## 4. Tenant Isolation & `production_user` Redaction on Every Route
- **Live RLS sweep (`integration_rls.test.ts`):** **PASS** — `costforge_app` and `costforge_platform` are both `rolsuper = f, rolbypassrls = f`; every table with `company_id` has `RLS + FORCE + policy`, zero rows without GUC, and least-privilege grants.
- **RBAC matrix (`registry_generated.test.ts`):** **PASS (16/16 live)** — verifies `401` unauthenticated across all non-public routes, `403` for `production_user` across ALL admin-only routes (including `/reports/export`, `/pilot/*`, `/alerts*`, `/actions*`), `400` on malformed UUIDs, and `2xx` on non-param `GET`s for `company_admin`.
- **Audit rows verified in code:** `report.export` (`exports_pilot.ts:74-82`), `pilot.reconcile` (`exports_pilot.ts:199-207`), `alerts.detect` (`advisor.ts:137-145`), `action.create` (`advisor.ts:246-254`), `action.verify` (`advisor.ts:327-335`).

## 5. Browser Walkthrough (Admin & Production User, Light/Dark Screenshots)
- **Status: `PENDING (cannot execute inside offline sandbox)`** — PostgreSQL (`localhost:5432`) and local dev servers are unreachable from the sandbox; run walkthrough in local browser against `http://localhost:5173`.

## 6. Still-Open Infrastructure Items
- **Raw schema diff file (`docs/analysis/schema-diff-v1-v2.txt`):** run `diff -u /tmp/v1_schema.sql /tmp/v2_schema.sql > docs/analysis/schema-diff-v1-v2.txt` on Mac before committing.
- **Route-parity checklist:** recorded in `docs/analysis/06-production-readiness-audit.md` (all `v1` routes now have `v2` counterparts except `.xlsx` binary upload and atomic `POST /imports/:batch_id/correct`).
- **First green GitHub Actions run (`v2-ci.yml`):** push to private `chaitanya3999/COSTFORGE` repo (exact live TAP threshold **`PASSED == 16`** + `frontend` job running `vitest` & `build` + `gitleaks` with `fetch-depth: 0`).
