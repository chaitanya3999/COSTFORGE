# CostForge v1 — 03 REST API Reference

> **Base URL:** `http://localhost:8000/api/v1`  
> **Live OpenAPI / Swagger:** `http://localhost:8000/docs` · Schema: `/openapi.json`  
> **Auth:** `Authorization: Bearer <access_jwt>` (plus `HttpOnly` cookie `costforge_refresh` on `/auth/*`)

---

## Standard Conventions

- **Pagination:** `page` (1-based, default `1`), `page_size` (default `25`, max `200`). Response shape:
  ```json
  { "items": [], "total": 41, "page": 1, "page_size": 25, "total_pages": 2 }
  ```
- **Error envelope:** `{ "detail": "Human-readable message" }` with standard HTTP codes (`400`, `401`, `403`, `404`, `409` on `EXCLUDE`/unique conflicts, `422` validation/all-or-nothing import abort, `429` login rate limit, `503` DB unavailable).
- **Money & Rates:** Serialized as decimal **strings** (e.g. `"600.000000"`, `"25.33"`) to prevent IEEE-754 float precision loss across JSON.
- **Request Tracing:** Every response includes `X-Request-Id`.

---

## Endpoint Catalog

### Operations
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/health` | Public | Liveness probe → `{"status":"ok"}` |
| `GET` | `/ready` | Public | Readiness probe (`SELECT 1` on PostgreSQL) |

### Authentication (`/auth`)
| Method | Path | Auth | Notes |
|---|---|---|---|
| `POST` | `/auth/login` | Public (rate limited) | Body: `{email, password}`. Sets `HttpOnly` refresh cookie, returns `TokenResponse`. |
| `POST` | `/auth/refresh` | Cookie | Rotates refresh token; replay revokes family. |
| `POST` | `/auth/logout` | Cookie | Revokes refresh token and clears cookie (`204`). |
| `GET` | `/auth/me` | Authenticated | Returns `{id, company_id, email, name, role, permissions}`. |

### Master Data
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` / `POST` | `/work-centres` | Read: All / Write: Admin | Tenant-configurable work centres (`CNC`, `VMC`, `PDC`, `SPM`…). |
| `GET` / `POST` | `/machines` | Read: All / Write: Admin | Paginated, `search`, `work_centre_id`. Never returns `hourly_rate`. |
| `DELETE` | `/machines/{id}` | Admin | Soft-delete only (`is_active=false`, `deleted_at=NOW()`). |
| `GET` / `POST` | `/machines/{id}/rates` | **Admin only (403 prod)** | Effective-dated rate history; `409` on overlapping dates. |
| `GET` / `POST` | `/customers` | **Admin only (403 prod)** | Paginated customer directory. |
| `GET` / `POST` | `/customer-prices` | **Admin only (403 prod)** | Effective-dated selling prices with `tax_treatment` & `gst_rate_pct`. |
| `GET` / `POST` | `/parts` | Read: All / Write: Admin | Paginated part master. |
| `GET` / `POST` | `/parts/{id}/routings` | Read: All / Write: Admin | Versioned multi-setup routing operations. |
| `PUT` | `/routings/{id}/eligible-machines` | Admin | Replace eligible machines list + preferred machine. |
| `GET` / `POST` | `/routings/{id}/cycle-standards` | Read: All / Write: Admin | Versioned standard cycle time (machine override or default). |

### Company Settings, Shifts & Users
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` / `PATCH` | `/company/settings` | Admin | Configurable defaults + `confirmation_status_json` (`pending_confirmation`). |
| `GET` / `POST` | `/shifts` | Read: All / Write: Admin | Shift definitions (`start_time`, `end_time`, `break_minutes`, `nominal_minutes`). |
| `GET` / `POST` | `/users` | Admin | User directory; Argon2id password hashing (min 10 chars). |

### Imports (`/imports`)
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/imports/templates/{type}` | Public / All | Download CSV template (`production` or `downtime`). |
| `POST` | `/imports/{type}/preview` | All authenticated | Multipart `file`. Validates structure/rows without committing. Zero financial fields returned. |
| `POST` | `/imports/{type}/commit` | All authenticated | Multipart `file`, optional `replaces_batch_id` (Admin only for replace). Transactional commit. |
| `POST` | `/imports/{batch_id}/void` | Admin | Body: `{reason}`. Soft-voids batch & children, freeing fingerprints. |
| `GET` | `/imports/history` | All authenticated | Paginated import batch history. |

### Costing, Dashboards, Analytics & Exports
| Method | Path | Auth | Notes |
|---|---|---|---|
| `POST` | `/costing/recalculate` | Admin | Body: `{date_from, date_to}`. Supersedes prior rows, recomputes & persists `unallocated_downtime_losses`. |
| `GET` | `/costing/runs/{entry_id}` | Admin | Backs **"Explain this number"** panel (exact inputs, IDs, quality notes, `settings_snapshot`). |
| `GET` | `/dashboards/a` | Admin | Query: `date_from`, `date_to`, `machine_id`, `shift_id`, `part_id`. Direct cost only. |
| `GET` | `/dashboards/b` | Admin | Identical filters to A; includes allocated breakdown & blockage downtime (`other` excluded by default unless policy=`include_other_in_downtime_allocation`), plus unallocated downtime as its own line item. |
| `GET` | `/analytics/machines` | Admin | MQ1 machine ranking by allocated downtime & direct cost. |
| `GET` | `/reports/export` | Admin | Query: `view=a\|b`, `date_from`, `date_to`. Formula-injection guarded CSV, logged in `audit_logs`. |

### AI Advisor, Audit & Pilot
| Method | Path | Auth | Notes |
|---|---|---|---|
| `GET` | `/alerts` | All (redacted for prod) | Hides `is_price_sensitive` & strips financial fields for `production_user`. |
| `POST` | `/alerts/{id}/actions` | Admin | Assign owner + due date (`baseline_snapshot_json` captured). |
| `POST` | `/actions/{id}/verify` | Admin | Mark `verified_improved` or `verified_no_change` with snapshot & notes. |
| `GET` | `/audit-logs` | Admin | Paginated append-only trail (`action`, `entity_type` filters). |
| `GET` | `/pilot/checklist` | Admin | Confirmation status & validator roster. |
| `GET` / `POST` | `/pilot/reconciliations` | Admin | System vs. manual Finance/Production variance checks. |
