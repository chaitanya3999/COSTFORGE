# CostForge — Manufacturing Costing & Profitability Intelligence

Multi-tenant B2B SaaS platform connecting shift-wise production performance, machine hourly rates, multi-setup part routings, customer pricing, downtime allocation, and rule-based improvement recommendations.

> **Stack:** **`v2/`** — Node.js / Express 5 / TypeScript Strict / exact `BigInt` `Dec` engine / PostgreSQL 16 + React 19 (TS Strict, Vite, Tailwind v4).  
> **New here?** Start with [`docs/SETUP_AND_MANUAL_TESTING_GUIDE.md`](docs/SETUP_AND_MANUAL_TESTING_GUIDE.md).

---

## Repository Structure

```text
COSTFORGE/
├── .github/workflows/v2-ci.yml   # gitleaks, Postgres 16, migrate, offline & live TAP gates, Vitest, build, npm audit
├── docs/
│   ├── SETUP_AND_MANUAL_TESTING_GUIDE.md  # Complete setup + manual testing walkthrough
│   ├── CODE_REVIEW_GUIDE.md               # Start here for senior engineer code review
│   ├── analysis/                          # Phase 0–B specs, costing spec (04), import spec (05), audits (06–09)
│   ├── conformance/                       # Shared costing-fixtures.json
│   └── testing/                           # Browser walkthrough checklist
├── v2/
│   ├── backend/
│   │   ├── sql/migrations/       # Numbered PostgreSQL 16 migrations (001–004)
│   │   ├── src/
│   │   │   ├── auth/             # Argon2id, 15m HS256 JWT, rotating refresh, rate limiter, RBAC
│   │   │   ├── audit/            # Append-only audit log writer (DB trigger enforced)
│   │   │   ├── costing/          # Pure BigInt Dec engine (zero floats) + Gate 8 math
│   │   │   ├── http/             # registerRoute() (Zod + role allowlist + OpenAPI 3.1) & Origin/CSRF guard
│   │   │   ├── imports/          # CSV/Indian-date/fingerprint/overlap/capacity validators + pure ZIP-bomb guard
│   │   │   ├── routes/           # masters, masters_extended, imports, costing, advisor, exports_pilot, p1_additions, analytics_p2, admin_crud
│   │   │   ├── config.ts         # Zod env validation + production startup safety checks
│   │   │   ├── db.ts             # Separate costforge_app (RLS-bound) & costforge_platform pools
│   │   │   ├── migrate.ts        # Advisory lock, per-file txn, SHA-256 checksum drift guard, --rebaseline
│   │   │   └── server.ts         # Express 5 app, helmet, structured logs, graceful shutdown
│   │   └── tests/                # 32 offline unit/property/conformance tests + 6 live PG suites
│   ├── frontend/                 # React 19 + TS Strict + Vite + Tailwind v4 + Recharts + Vitest
│   ├── docker-compose.yml        # PostgreSQL 16 + backend container setup
│   └── docker/backup.sh          # pg_dump / pg_restore helper
```

---

## Security & Engineering Highlights

- **Exact monetary arithmetic:** Zero floats (`BigInt` `Dec` at `10^12` scale in `v2`; `NUMERIC(18,6)` in PostgreSQL).
- **Multi-tenant isolation:** App connects as non-superuser, non-`BYPASSRLS` role **`costforge_app`**; every tenant table enforces `FORCE ROW LEVEL SECURITY` + composite tenant FKs `(company_id, id)`. No `app.bypass_rls` GUC exists.
- **No silent Super Admin fallback:** `owner_super_admin` selects an explicit tenant via the header **Company Switcher** (`X-Company-Id`).
- **Auth & RBAC:** Argon2id passwords, 15-min in-memory access JWT, HttpOnly rotating SHA-256 refresh cookie with Origin/CSRF guard, per-request `is_active` check, server-side role enforcement on every route via `registerRoute()`.
- **Append-only audit trail:** Enforced by PostgreSQL trigger + revoked `UPDATE`/`DELETE`/`TRUNCATE` on `costforge_app`.
- **Safe ingestion:** `.csv` & `.xlsx` (`read-excel-file`, **0 high vulnerabilities**), pure zero-dep ZIP-bomb & OOXML structure guard before parsing, formula-injection guard on exports, SHA-256 duplicate fingerprint, overlap & shift-capacity validation, atomic void+replace (`/correct`).

---

## Quick Start (`v2`)

### 1. Apply migrations (PostgreSQL 16)
```bash
cd v2/backend
npm install
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
APP_ROLE_PASSWORD="change_me_app_role" \
PLATFORM_ROLE_PASSWORD="change_me_platform_role" \
  npx tsx src/migrate.ts
```

### 2. Run Backend & Frontend
```bash
# Terminal 1 — Backend (http://localhost:8000, OpenAPI at /openapi.json)
cd v2/backend
DATABASE_URL="postgresql://costforge_app:change_me_app_role@localhost:5432/costforge" \
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
CORS_ORIGINS="http://localhost:5173" \
  npm run dev

# Terminal 2 — Frontend (http://localhost:5173)
cd v2/frontend
npm install
npm run dev
```

### 3. Run Checks & Tests
```bash
# Backend typecheck & 32 offline unit/property/conformance/registry tests
cd v2/backend && npx tsc --noEmit && node --test tests/costing.test.ts tests/advisor_and_imports.test.ts tests/production_gates.test.ts tests/registry_and_csrf.test.ts tests/all_routes_registered.test.ts tests/migration_checksum.test.ts tests/xlsx_guard.test.ts

# Backend live PostgreSQL suite (requires running Postgres 16)
cd v2/backend
PLATFORM_DATABASE_URL="postgresql://costforge:change_me_local_only@localhost:5432/costforge" \
DATABASE_URL="postgresql://costforge_app:change_me_app_role@localhost:5432/costforge" \
  npm run test:live

# Dependency audit
cd v2/backend && npm audit --audit-level=high

# Frontend Vitest component tests & production build
cd v2/frontend && npx vitest run && npm run build
```

---

## Current Verification Snapshot
- **Offline backend:** `tsc --noEmit` clean; `32 / 32 PASS` (`# skipped 0`).
- **Live PostgreSQL backend:** `26 / 26 PASS` reported on local macOS Postgres 16 (`golden_e2e`, `imports_regression`, `p1_p2_live`, `registry_generated`, `http_slice1`, `integration_rls`).
- **Frontend:** `vitest` `9 / 9 PASS` (2 files); `tsc --noEmit && vite build` clean.
- **Security audit:** `npm audit --audit-level=high` → `0 vulnerabilities`.

See [`docs/CODE_REVIEW_GUIDE.md`](docs/CODE_REVIEW_GUIDE.md) for the reviewer walkthrough and [`docs/analysis/09-build-complete.md`](docs/analysis/09-build-complete.md) for the complete requirement-by-requirement status checklist.
