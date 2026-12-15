# CostForge v1 — 02 Database Schema, Security & RBAC

> **Engine:** PostgreSQL 16 (`btree_gist` extension enabled) · **Migrations:** `0001`–`0005` under `v1/backend/alembic/versions/`

---

## 1. Defence-in-Depth Tenant Isolation

Every tenant-owned table enforces **three** independent isolation layers:
1. **Application layer:** FastAPI `get_current_user()` extracts `company_id` from the verified JWT/DB user row — never from an untrusted request body. (Only `owner_super_admin` may supply `X-Company-Id`.)
2. **PostgreSQL Row-Level Security (`FORCE ROW LEVEL SECURITY`):** Every transaction sets `app.current_company_id` (and `app.bypass_rls = 'off'`), restricting reads and writes at the database row level.
3. **Composite Tenant Foreign Keys:** Every tenant table declares `UNIQUE (company_id, id)` and references parents with `FOREIGN KEY (company_id, parent_id) REFERENCES parent(company_id, id)`. Cross-tenant FK linking is physically impossible.

---

## 2. Complete Table Catalog

### Tenancy, Auth, RBAC & Audit (`0001_phase1a_baseline.py`)
| Table | Key Columns & Constraints | RLS |
|---|---|---|
| `companies` | `id (UUID PK)`, `code (UNIQUE)`, `legal_name`, `currency ('INR')`, `timezone ('Asia/Kolkata')`, `is_demo`, `is_active`, `created_at` | Root tenant table |
| `company_settings` | `company_id (PK/FK)`, `price_tax_treatment`, `productive_time_mode`, `quality_cost_treatment`, `rework_treatment`, `downtime_allocation_method`, `other_downtime_policy`, `unallocated_downtime_policy`, `rounding_mode`, `currency_decimal_places`, `unit_cost_decimal_places`, `qty_reconciliation_mode`, `import_commit_mode`, `backdated_recalc_mode`, `external_llm_enabled (default false)`, `alert_thresholds_json`, `pilot_validators_json`, `confirmation_status_json` | **FORCE RLS** |
| `roles`, `permissions`, `role_permissions` | 3 roles: `owner_super_admin`, `company_admin`, `production_user`; 10 fine-grained permissions | Global system tables |
| `users` | `id`, `company_id (nullable only for Super Admin)`, `email (UNIQUE)`, `name`, `password_hash (Argon2id)`, `role_id`, `is_active`, `last_login_at`, `deleted_at`, `created_at` | Checked per request |
| `refresh_tokens` | `id`, `user_id`, `token_hash (SHA-256 UNIQUE)`, `family_id`, `expires_at`, `revoked_at`, `replaced_by_id`, `created_at` | Auth store |
| `audit_logs` | `id`, `company_id`, `actor_user_id`, `actor_email`, `actor_role`, `action`, `entity_type`, `entity_id`, `before_json`, `after_json`, `request_id`, `created_at` | **Append-only DB trigger** (`BEFORE UPDATE OR DELETE` raises exception) |

### Master Data (`0001_phase1a_baseline.py`)
| Table | Key Integrity Constraints | RLS |
|---|---|---|
| `work_centres` | `UNIQUE (company_id, code)`, soft-delete (`is_active`, `deleted_at`) | **FORCE RLS** |
| `machines` | Composite FK to `work_centres`, `UNIQUE (company_id, code)`, soft-delete | **FORCE RLS** |
| `machine_rates` | `hourly_rate NUMERIC(18,6)`, **`includes_downtime_allowance BOOL`** (single source of truth), `EXCLUDE USING gist` non-overlapping date ranges | **FORCE RLS** |
| `customers` | `UNIQUE (company_id, code)`, soft-delete | **FORCE RLS** |
| `parts` | Composite FK to `customers`, `UNIQUE (company_id, code)`, soft-delete | **FORCE RLS** |
| `customer_prices` | `selling_price NUMERIC(18,6)`, `tax_treatment`, `gst_rate_pct`, `EXCLUDE USING gist` non-overlapping date ranges | **FORCE RLS** |
| `routing_operations` | Versioned (`revision`, `effective_from`, `effective_to`), `EXCLUDE USING gist` non-overlapping ranges per `(company_id, part_id, setup_code)` | **FORCE RLS** |
| `eligible_machines` | Composite FKs to `routing_operations` and `machines`, `UNIQUE (company_id, routing_operation_id, machine_id)` | **FORCE RLS** |
| `cycle_time_standards` | `machine_id` nullable (`NULL` = operation default), `standard_cycle_seconds INT`, `EXCLUDE USING gist` using `COALESCE(machine_id, zero-uuid)` | **FORCE RLS** |
| `shifts` | `UNIQUE (company_id, code)`, `start_time`, `end_time`, `break_minutes`, `nominal_minutes` | **FORCE RLS** |

### Imports, Costing, Advisor & Pilot (`0002`–`0005`)
| Table | Migration | Key Constraints | RLS |
|---|---|---|---|
| `import_batches` | `0002` | `file_hash`, `status (previewed\|committed\|voided\|failed)`, `replaces_batch_id`, `voided_at`, `void_reason` | **FORCE RLS** |
| `import_row_errors` | `0002` | Composite FK to `import_batches`, `row_number`, `severity`, `code`, `message` | **FORCE RLS** |
| `production_entries` | `0002` | Partial unique index `uq_prod_fingerprint_active (company_id, row_fingerprint) WHERE voided_at IS NULL` | **FORCE RLS** |
| `downtime_entries` | `0002` | Partial unique index `uq_downtime_active (company_id, production_date, shift_id, machine_id, category, reason_code) NULLS NOT DISTINCT WHERE voided_at IS NULL` | **FORCE RLS** |
| `costing_results` | `0003` | **Setup-level costs ONLY (no revenue/profit/margin)**, `NUMERIC(18,6)`, `settings_snapshot_json`, `is_stale`, `superseded_at` | **FORCE RLS** |
| `unallocated_downtime_losses` | `0003` | Holds shift downtime when eligible productive minutes = `0`, `superseded_at` | **FORCE RLS** |
| `alerts` | `0004` | `UNIQUE (company_id, fingerprint)`, `is_price_sensitive`, `llm_validation_status` | **FORCE RLS** |
| `action_items` | `0004` | Composite FK to `alerts`, `owner_user_id`, `due_date`, `baseline_snapshot_json`, `verification_snapshot_json` | **FORCE RLS** |
| `pilot_reconciliations` | `0005` | Composite FK to `production_entries`, `system_value`, `manual_value`, `variance`, `within_tolerance`, `validator_role` | **FORCE RLS** |

---

## 3. Authentication & Token Lifecycle

- **Password hashing:** `argon2-cffi` (Argon2id). Plaintext passwords never stored or logged.
- **Access token:** Signed HS256 JWT (`15 min` default), held **only in memory** on the frontend (`apiClient.ts` — never `localStorage`).
- **Refresh token:** Random 48-byte URL-safe token stored as SHA-256 hash in `refresh_tokens`, delivered in an **`HttpOnly; SameSite=Lax` cookie** (`Secure=true` in production HTTPS). Rotated on every `/auth/refresh`; reusing a revoked token revokes the **entire `family_id`**.
- **Per-request revocation:** `get_current_user()` checks `user.is_active` and `user.deleted_at IS NULL` on every request.
- **Login rate limiting:** Sliding-window limiter (`5`/min per IP+email, `20`/min per IP → HTTP `429`).

---

## 4. RBAC & `production_user` Redaction Matrix

| Capability | `owner_super_admin` | `company_admin` | `production_user` |
|---|---|---|---|
| Upload production/downtime CSV & view previews/history | Yes | Yes | **Yes (zero financial fields)** |
| View machines, work centres, parts, routings, shifts | Yes | Yes | Yes (**no `hourly_rate`**) |
| View/edit machine rates & customer selling prices | Yes | Yes | **HTTP 403** |
| View Dashboard A / B, profitability, exports | Yes | Yes | **HTTP 403** |
| View AI Advisor alerts | Yes | Yes | Non-price alerts only (**`estimated_opportunity_note` & financial keys stripped**) |
| Manage users, settings, audit logs, pilot reconciliations | Yes | Yes | **HTTP 403** |

Automated redaction scanner: `find_forbidden_financial_keys()` in `app/auth/rbac.py` recursively checks JSON responses for 29 forbidden financial keys.
