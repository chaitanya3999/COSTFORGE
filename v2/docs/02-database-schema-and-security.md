# CostForge v2 — 02 Database Schema, Security & RBAC

> **Database:** Shared PostgreSQL 16 schema created by `v1/backend/alembic/versions/0001`–`0005`.  
> **Important v2 raw-SQL rule:** Because SQLAlchemy applied `default=_utcnow` in Python (not DB-side `DEFAULT NOW()`), **every raw SQL `INSERT` in `v2` MUST pass `NOW()` explicitly for `created_at` / `updated_at`.**

---

## 1. Tenant Isolation (3 Defence-in-Depth Layers)

1. **`requireAuth` middleware (`src/auth/rbac.ts`):** Queries PostgreSQL on every request for `is_active`, `deleted_at`, role, and permissions. Derives `effectiveCompanyId` from the user row (only `owner_super_admin` may supply `X-Company-Id`; if omitted, defaults to the first active company for convenient browsing).
2. **`withTenantTransaction()` (`src/db.ts`):** Sets transaction-local PostgreSQL settings `app.bypass_rls` and `app.current_company_id` before executing any query so **`FORCE ROW LEVEL SECURITY`** restricts every row.
3. **Composite Foreign Keys `(company_id, id)`:** Enforced inside PostgreSQL across all tenant relations.

---

## 2. Shared PostgreSQL 16 Tables Used by v2

- **Tenancy & Auth:** `companies`, `company_settings`, `roles`, `permissions`, `role_permissions`, `users`, `refresh_tokens`, `audit_logs` (immutable trigger `trg_audit_logs_immutable`).
- **Masters:** `work_centres`, `machines`, `machine_rates` (`EXCLUDE` non-overlapping dates + `includes_downtime_allowance`), `customers`, `parts`, `customer_prices`, `routing_operations`, `eligible_machines`, `cycle_time_standards`, `shifts`.
- **Operations & Analytics:** `import_batches`, `import_row_errors`, `production_entries` (`uq_prod_fingerprint_active`), `downtime_entries` (`uq_downtime_active NULLS NOT DISTINCT`), `costing_results` (setup-level only), `unallocated_downtime_losses`, `alerts`, `action_items`, `pilot_reconciliations`.

---

## 3. Auth & Token Security (`src/auth/security.ts`)

- **Password hashing:** `argon2` (`argon2id`).
- **Access JWT:** HS256, `15 min` expiry, stored strictly **in memory** on the React frontend (`apiClient.ts`).
- **Refresh token:** 48-byte `base64url` secret, SHA-256 hash stored in `refresh_tokens`, delivered in `HttpOnly; SameSite=Lax` cookie (`Secure=true` in HTTPS prod).
- **Replay detection:** Presenting an already-revoked refresh token immediately revokes all tokens in that `family_id`.
- **Login rate limiter:** In-memory sliding window (`5`/min per IP+email, `20`/min per IP → HTTP `429`).

---

## 4. `production_user` Redaction

- HTTP `403` enforced server-side on `/machines/:id/rates`, `/company/settings`, `/dashboards/a`, `/dashboards/b`, and `/audit-logs`.
- `GET /machines` never selects or returns `hourly_rate`.
- `findForbiddenFinancialKeys()` & `redactForProductionUser()` provide recursive key-level scanning/stripping for 29 forbidden financial keys.
