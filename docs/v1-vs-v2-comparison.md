# CostForge — v1 vs. v2 Side-by-Side Comparison

Both versions live in separate folders and share the **exact same specification** ([`analysis/`](analysis/)) and **exact same PostgreSQL 16 database schema**.

| Dimension | `v1/` (Python / FastAPI) | `v2/` (Node.js / Express 5) |
|---|---|---|
| **Documentation** | [`v1/docs/README.md`](../v1/docs/README.md) | [`v2/docs/README.md`](../v2/docs/README.md) |
| **Backend Runtime** | Python 3.12+ / FastAPI / Pydantic v2 | Node.js 22+ / Express 5 / TypeScript Strict |
| **Frontend** | React 19 + TS Strict + Vite + Tailwind v4 | React 19 + TS Strict + Vite + Tailwind v4 |
| **Database** | PostgreSQL 16 (SQLAlchemy 2 + Alembic `0001`–`0005`) | PostgreSQL 16 (`pg` pool + RLS tenant wrapper) |
| **Money Arithmetic** | Python `decimal.Decimal` (`NUMERIC(18,6)`) | Exact `BigInt` fixed-point `Dec` (`10^12` scale, zero floats) |
| **Password Hashing** | `argon2-cffi` (Argon2id) | `argon2` (Argon2id) |
| **Auth Tokens** | Short-lived JWT + rotating `HttpOnly` refresh cookie | Short-lived JWT + rotating `HttpOnly` refresh cookie |
| **Unit Tests Verified** | **31 / 31** (`python3 -m unittest`) | **8 / 8** (`node --test tests/*.test.ts`) |
| **Type Safety** | `mypy` strict / zero TS `any` | `tsc --noEmit` 0 errors / zero TS `any` |
| **API Completeness** | Full routes (`auth`, `audit`, `masters`, `company`, `imports`, `costing`, `dashboards`, `advisor`, `pilot`) | Core routes live (`health`, `ready`, `auth`, `work-centres`, `machines`, `rates`, `settings`, `dashboards/a|b`, `audit-logs`) |
| **Best For** | Full Python/FastAPI data & accounting backend with OpenAPI docs | Unified TypeScript/JavaScript monorepo stack (React + Node.js) |
