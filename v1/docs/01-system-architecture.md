# CostForge v1 — 01 System Architecture & Technical Design

> **Stack:** Python 3.12+ (verified on 3.14.6) · FastAPI · Pydantic v2 · SQLAlchemy 2.0 · Alembic · PostgreSQL 16 · React 19 · TypeScript (`strict: true`) · Vite · Tailwind CSS v4

---

## 1. Purpose & Product Summary

CostForge is a multi-tenant B2B SaaS platform for precision manufacturing plants (initially scoped on **41 machines: 9 CNC + 32 VMC**). It connects shop-floor shift production records, effective-dated machine hourly rates, versioned multi-setup part routings, customer selling prices, downtime allocation, and a deterministic AI Improvement Advisor into two consistent profitability views:

- **Dashboard A (Direct Cost — without downtime allocation):** Answers *"Is this part economical to manufacture while the machine is running?"*
- **Dashboard B (Cost Including Downtime Allocation):** Answers *"What is the effective cost after machine breakdown and blockage downtime?"*

---

## 2. Deployment & Runtime Architecture

```mermaid
flowchart LR
    B["Browser (React 19 SPA, TS Strict)"] -->|HTTPS / Bearer Access JWT + HttpOnly Refresh Cookie| RP["Reverse Proxy (TLS Termination, CORS)"]
    RP --> API["FastAPI / Uvicorn (Python 3.12+)"]
    API --> MW["Request ID + Structured JSON Logging Middleware"]
    MW --> AUTH["Auth (Argon2id, Rate Limit, Per-Request is_active) & RBAC"]
    AUTH --> TEN["RLS Tenant Context (app.current_company_id)"]
    TEN --> SVC["Domain Services (Masters, Imports, Costing, Advisor, Pilot)"]
    SVC --> ENG["Pure Decimal Costing Engine (zero floats, seconds)"]
    SVC --> ADV["Rule Engine + Hardened LLMProvider (opt-in)"]
    SVC --> AUD["Append-Only AuditLog Writer"]
    SVC --> PG["PostgreSQL 16 (Composite FKs, EXCLUDE, FORCE RLS, Trigger)"]
```

---

## 3. Architectural Layers (`v1/backend/app/`)

| Layer | Directory | Responsibility |
|---|---|---|
| **HTTP / OpenAPI** | `api/v1/` | Versioned REST routers (`auth`, `audit`, `masters`, `company`, `imports`, `costing`, `dashboards`, `advisor`, `pilot`), Pydantic v2 validation, pagination (`page`, `page_size`, `total`, `total_pages`). |
| **Auth & RBAC** | `auth/` | `argon2-cffi` Argon2id hashing, short-lived JWT (`15 min`), rotating SHA-256 refresh tokens, sliding-window login rate limiter, per-request `is_active` check, financial-field redaction scanner. |
| **Pure Costing Engine** | `costing/` | Zero ORM/DB/HTTP dependencies. `Decimal` only (`NUMERIC(18,6)` intermediate). `service.py` wraps DB loading, superseding, `unallocated_downtime_losses`, and stale marking. |
| **Import Pipeline** | `imports/` | Template generation, CSV formula-injection guard, magic-byte & deep OOXML check, zip-bomb & row limits, Indian date parsing (`MM/DD/YYYY` rejected), duplicate SHA-256 fingerprint, overlap & shift-capacity validation. |
| **AI Advisor** | `advisor/` | Deterministic 6-area rule engine, alert fingerprinting & worsening deduplication, `<UNTRUSTED_DATA>` prompt-injection defence, LLM numeric output validator, per-tenant `external_llm_enabled` opt-in. |
| **Audit** | `audit/` | Immutable append-only `AuditLog` writer enforced at DB level via `BEFORE UPDATE OR DELETE` trigger. |
| **ORM & Migrations** | `models/`, `alembic/` | SQLAlchemy 2.0 models + 5 sequential PostgreSQL 16 migrations (`0001`–`0005`). |

---

## 4. Frontend Layers (`v1/frontend/src/`)

| Layer | Files | Responsibility |
|---|---|---|
| **Providers** | `app/providers/ThemeProvider.tsx`, `AuthProvider.tsx` | Persisted light/dark theme; in-memory access JWT (never `localStorage`) + automatic `HttpOnly` refresh cookie session hydration. |
| **API Client** | `services/apiClient.ts`, `masterService.ts` | Centralized base URL (`VITE_API_BASE_URL`), auth header injection, transparent `401` refresh retry, typed error handling (`ApiError`). |
| **Layout & Shell** | `components/layout/AppLayout.tsx`, `app/router.tsx` | Responsive desktop sidebar + mobile drawer, role-filtered navigation, light/dark toggle, sign-out. |
| **UI Primitives** | `components/common/Primitives.tsx`, `Modal.tsx` | Accessible `MetricCard`, `StatusBadge`, `EmptyState`, `ErrorState`, `LoadingState`, Escape-closable ARIA `Modal`. |
| **Feature Pages** | `features/auth`, `masters`, `costing`, `company-settings` | `LoginPage`, `MachinesPage` (+ Rate History modal), `CostDashboardPage` (A/B, URL-synced filters, Recharts cycle bars, Explain modal), `CompanySettingsPage` (Pending confirmation badges). |
| **Types & Utils** | `types/domain.ts`, `utils/format.ts` | Strict TS domain types (`no-explicit-any: error`), Indian numbering (`₹30,00,000`, `(₹1,20,000)`, lakh/crore). |

---

## 5. Key Architectural Decisions

1. **PostgreSQL 16 only (SQLite explicitly rejected in `database.py`):** Required for exact `NUMERIC(18,6)` fidelity, `btree_gist` `EXCLUDE` non-overlapping effective dates, `UNIQUE ... NULLS NOT DISTINCT`, composite tenant FKs, and `FORCE ROW LEVEL SECURITY`.
2. **Setup-level vs. part-level separation:** `costing_results` stores setup-level costs only — never `revenue`, `profit_loss`, or margin. Revenue/profit/`machine-cost margin` are computed strictly at part level using the final routing operation's `accepted_qty`.
3. **Single source of truth for `rate_basis`:** `machine_rates.includes_downtime_allowance` lives per rate row (no duplicate company-level override).
4. **Soft-delete only for referenced masters:** `machines`, `work_centres`, `customers`, `parts`, `routing_operations`, `shifts`, and `users` use `is_active = false` / `deleted_at`.
5. **Void/correct imports, never hard-delete:** Committed batches are soft-voided, freeing duplicate fingerprints and marking affected costing results for recalculation.
