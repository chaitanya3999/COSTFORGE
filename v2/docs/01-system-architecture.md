# CostForge v2 — 01 System Architecture & Technical Design

> **Stack:** Node.js 22+ (verified on v26.13.0) · Express 5 · TypeScript (`strict: true`, zero `any`) · Exact `BigInt` `Dec` engine · PostgreSQL 16 (`pg`) · React 19 · Vite · Tailwind CSS v4

---

## 1. Purpose & Product Summary

CostForge v2 is a unified TypeScript/JavaScript implementation of the exact same CostForge B2B SaaS specification as `v1/`. It shares the **exact PostgreSQL 16 database schema**, composite tenant FKs, `EXCLUDE` constraints, `NULLS NOT DISTINCT` downtime uniqueness, append-only `audit_logs` trigger, and `FORCE ROW LEVEL SECURITY` policies.

---

## 2. Runtime Architecture

```mermaid
flowchart LR
    B["Browser (React 19 SPA, TS Strict)"] -->|HTTPS / Bearer Access JWT + HttpOnly Refresh Cookie| RP["Reverse Proxy (TLS, CORS)"]
    RP --> API["Express 5 / Node.js (TS Strict)"]
    API --> MW["X-Request-Id + Structured JSON Logs"]
    MW --> AUTH["Auth (Argon2id, Rate Limit, Per-Request is_active) & RBAC"]
    AUTH --> TEN["withTenantTransaction() (SET LOCAL app.current_company_id)"]
    TEN --> ENG["Pure BigInt Dec Costing Engine (10^12 scale, zero floats)"]
    TEN --> ADV["Advisor Rules + Hardened LLM Adapter"]
    TEN --> AUD["Append-Only AuditLog Writer (explicit NOW())"]
    TEN --> PG["PostgreSQL 16 (shared v1 schema, FORCE RLS, Triggers)"]
```

---

## 3. Backend Module Map (`v2/backend/src/`)

| File | Responsibility |
|---|---|
| `config.ts` | Zod-validated env configuration (reads `.env` and `../.env`; explicitly rejects `sqlite://`). |
| `db.ts` | `pg.Pool` (max 20) + `withTenantTransaction(companyId, bypassRls, fn)` issuing `BEGIN`, `set_config('app.bypass_rls', ...)`, `set_config('app.current_company_id', ...)`, `COMMIT`/`ROLLBACK`. |
| `server.ts` | Express 5 app, CORS (`credentials: true`), `cookie-parser`, request ID/JSON logger, `/health`, `/ready`, `/auth/*`, `/work-centres`, `/machines`, `/machines/:id/rates`, `/company/settings`, `/dashboards/a`, `/dashboards/b`, `/audit-logs`. |
| `costing/decimal.ts` | Zero-dependency exact `BigInt` fixed-point `Dec` (`INTERNAL_SCALE = 12`), `ROUND_HALF_UP` & `ROUND_HALF_EVEN`, `sumDec()`, `assertNoFloat()` rejecting JS floats with `TypeError`. |
| `costing/types.ts` | Strict TS interfaces for all costing inputs, records, settings, outputs, and summaries. |
| `costing/engine.ts` | 1:1 port of CostForge formulas: golden vector, multi-setup reject flow, quality/rework options, productive-time modes, downtime allocation/`other`/unallocated, `includes_downtime_allowance` double-count guard, cycle standard precedence, GST normalization, overnight shifts, machine utilisation. |
| `auth/security.ts` | `argon2` (Argon2id), `jsonwebtoken` HS256 (15m access JWT), SHA-256 rotating refresh tokens, `SlidingWindowRateLimiter`. |
| `auth/rbac.ts` | `requireAuth` (per-request DB `is_active` & `deleted_at` check), `requireRoles`, `findForbiddenFinancialKeys()`, `redactForProductionUser()`, Super Admin default active-company fallback. |
| `audit/service.ts` | Append-only `audit_logs` writer passing explicit `NOW()` for `created_at`. |
| `imports/validator.ts` | `sanitizeCsvCell()` formula-injection guard, strict `parseIndianDate()` (rejects `MM/DD/YYYY`), `computeProductionFingerprint()` (SHA-256). |
| `advisor/rules.ts` | Deterministic cycle-time detection, SHA-256 fingerprint, `shouldEmitOrEscalate()` dedupe & worsening delta. |
| `advisor/llm.ts` | `sanitizeUntrustedText()`, `<UNTRUSTED_DATA>` delimiter prompt builder, `validateLlmNumbersAgainstSource()`, `generateValidatedExplanation()` with template fallback & per-tenant opt-in. |

---

## 4. Frontend (`v2/frontend/src/`)

Identical modular React 19 + TypeScript (strict, zero `any`) + Vite + Tailwind CSS v4 frontend as `v1/`, talking to `http://localhost:8000/api/v1` (`VITE_API_BASE_URL`).

---

## 5. Exact TypeScript Config Note

`v2/backend/tsconfig.json` uses:
- `"strict": true`
- `"noUncheckedIndexedAccess": true`
- `"allowImportingTsExtensions": true` + `"noEmit": true` (supports running `.ts` directly under both `tsx` and Node v26 native type stripping).
