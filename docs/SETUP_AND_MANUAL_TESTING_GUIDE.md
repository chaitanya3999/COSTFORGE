# CostForge — Complete Setup & Manual Testing Guide

A step-by-step guide to start **CostForge** (`v2/` — Node.js/Express 5/TypeScript + React 19 + PostgreSQL 16) locally and manually verify every feature end-to-end.

---

## 1. Prerequisites
- **Node.js 22+** (`node -v`)
- **PostgreSQL 16** running locally (`brew services start postgresql@16` on macOS)
- Local database `costforge` created with roles `costforge` (migrator/owner) and `costforge_app` (non-superuser, non-`BYPASSRLS` runtime role)

---

## 2. Database Setup & Migrations

```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
npm install

# Run all numbered migrations (001 through 004)
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
APP_ROLE_PASSWORD="change_me_app_role" \
PLATFORM_ROLE_PASSWORD="change_me_platform_role" \
  npx tsx src/migrate.ts
```

*(What this does: acquires advisory lock `7429103`, applies each migration in its own transaction with SHA-256 checksum verification, enforces `FORCE RLS` + least-privilege grants, and provisions the runtime DB roles.)*

---

## 3. Start the Backend & Frontend

### Terminal 1 — Backend API (`http://localhost:8000`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
cp -n ../.env.example ../.env
DATABASE_URL="postgresql://costforge_app:change_me_app_role@localhost:5432/costforge" \
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
CORS_ORIGINS="http://localhost:5173" \
  npm run dev
```

Quick API checks:
- Health: `curl http://localhost:8000/api/v1/health`
- Readiness: `curl http://localhost:8000/api/v1/ready`
- OpenAPI 3.1 Spec: `http://localhost:8000/openapi.json`

### Terminal 2 — Frontend UI (`http://localhost:5173`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/frontend
npm install
npm run dev
```

---

## 4. Demo Login Accounts
| Role | Email | Password | Notes |
|---|---|---|---|
| **Company Admin** | `admin@samarth.demo` | `ChangeMe!123` | Scoped to Samarth Industries (full access) |
| **Production User** | `shift@samarth.demo` | `ChangeMe!123` | Upload & masters only (**no** rates, prices, dashboards, or alerts) |
| **Super Admin** | `superadmin@costforge.local` | `ChangeMe!123` | Platform-wide; must pick a company from the header dropdown |

---

## 5. Manual Testing Checklist (Step-by-Step)

### A. Company Admin Verification (`admin@samarth.demo`)
1. **Login & Theme** (`/`):
   - Sign in at `http://localhost:5173/login`.
   - Confirm redirect to `/dashboard` with **no** hardcoded demo banner in the header.
   - Click the moon/sun icon → verify light and dark mode contrast.
2. **Masters — Machines & Rates** (`/masters/machines`):
   - Confirm **41 machines** (`CNC-01`..`09` + `VMC-01`..`32`).
   - Search `"VMC-05"` → verify instant filter.
   - Open **Rates** on any machine → verify effective-dated hourly rate history and try adding an overlapping date range (expect `409` error).
3. **Masters — Parts & Multi-Setup Routings** (`/masters/parts`):
   - Confirm part `P-100` expands to show `OP10-CNC` (60s) and `OP20-VMC` (90s).
4. **Masters — Customers & Prices** (`/masters/customers`):
   - Confirm customer `Apex Automotive Pvt Ltd` (`CUST-APEX`) and selling price `₹24.00` excl. GST for `P-100`.
5. **Masters — Shifts & Reason Codes** (`/masters/shifts`, `/masters/reasons`):
   - Confirm `SHIFT-A`, `SHIFT-B`, `SHIFT-C` are active (`480 min`).
   - Add a test reason code (`downtime_breakdown`, `BRK-TEST`, `"Test fault"`) and delete it via the trash button.
6. **Shift Production & Downtime Import** (`/production/import`):
   - Upload `v2/backend/tests/fixtures/sample_production_96_rows.csv` → click **Validate & Preview** (expect `96` valid, `0` errors) → click **Commit Import**.
   - Upload the **same file** again → verify duplicate detection blocks all `96` rows (`DUPLICATE_ROW`).
   - Switch to **Downtime Report** → upload `v2/backend/tests/fixtures/sample_downtime_16_rows.csv` → **Validate & Preview** (`16` valid) → **Commit Import**.
   - Try uploading a legacy `.xls` file → confirm clean `400` rejection.
7. **Costing Recalculation & Dashboards A/B**:
   - Click **Recalculate Period** for **`2026-12-01` → `2026-12-16`**.
   - Open **Overview** (`/dashboard`): verify non-zero Accepted Qty, Revenue, Direct Cost, and `B − A` downtime delta.
   - Open **Dashboard A** (`/costing/direct`): verify KPIs, **Standard vs Actual** cycle bars, **Cost & Performance Drivers**, **Explain** modal, and **Export CSV** download.
   - Open **Dashboard B** (`/costing/downtime-allocated`): verify `Manufacturing Cost` is higher than Dashboard A by the allocated breakdown & blockage cost.
8. **AI Improvement Advisor** (`/advisor`):
   - Click **Run Rule Detection** → verify cycle-time alerts appear with confirmed findings separated from hypotheses.
   - Click **Run Rule Detection** again → verify alerts are **deduplicated** (not duplicated).
9. **Team & Roles + Password Controls** (`/administration/users`):
   - Create a temporary user → edit name/role → toggle **Active / Disabled** → click **Reset Password** → soft-delete the temp user.
   - Click the key icon in the top header → verify **Change Password** modal opens.
10. **Immutable Audit Trail** (`/administration/audit`):
    - Verify entries exist for login, master edits, imports, recalculation, export, and alert detection.
11. **Company Settings** (`/settings/company`):
    - Save a policy toggle and refresh the page → confirm persistence.

### B. Super Admin Verification (`superadmin@costforge.local`)
1. Sign in → confirm header shows **Select company…** dropdown and main area prompts you to select a tenant (no silent default company!).
2. Pick **Samarth Industries** → verify all pages load cleanly.
3. Open **Companies** (`/platform/companies`) → verify only active companies appear.

### C. Production User Redaction Check (`shift@samarth.demo`)
1. Sign in → confirm redirect to `/production/import`.
2. Verify sidebar **hides** Overview, Dashboards A/B, AI Advisor, Customers, Companies, Team, Audit, and Settings.
3. Open **Machines** (`/masters/machines`) and **Parts** (`/masters/parts`) → confirm **zero** `₹`, hourly rates, selling prices, or **Rates** buttons appear.
4. Manually navigate to `http://localhost:5173/costing/direct` and open Browser DevTools **Network** tab → confirm API returns **`403 Forbidden`**.
5. Upload/preview a CSV → confirm Network response JSON contains **only** row counts and validation errors (zero financial fields).

---

## 6. Automated Test Commands

```bash
# Backend offline unit, property, conformance & route-registry tests (32 tests)
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
npx tsc --noEmit
node --test tests/costing.test.ts tests/advisor_and_imports.test.ts tests/production_gates.test.ts tests/registry_and_csrf.test.ts tests/all_routes_registered.test.ts tests/migration_checksum.test.ts tests/xlsx_guard.test.ts

# Backend live PostgreSQL suite (26 tests incl. golden E2E & RLS sweep)
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
DATABASE_URL="postgresql://costforge_app:change_me_app_role@localhost:5432/costforge" \
  npm run test:live

# Backend dependency security audit
npm audit --audit-level=high

# Frontend Vitest component tests & production build
cd /Users/chaitanya/Codding/COSTFORGE/v2/frontend
npx vitest run
npm run build
```

---

## 7. Known Troubleshooting
- **`Tenant company context required`:** You are logged in as Super Admin without selecting a company in the header dropdown.
- **`Unknown shift_code 'A'`:** The seeded database uses `SHIFT-A`, `SHIFT-B`, and `SHIFT-C`.
- **Empty dashboards (`₹0.00`):** Ensure production/downtime CSVs are committed and **Recalculate Period** was clicked for the matching date range.
- **Database not reachable:** Start PostgreSQL with `brew services start postgresql@16`.
