# CostForge v2 — 03 REST API Reference

> **Base URL:** `http://localhost:8000/api/v1`  
> **Auth:** `Authorization: Bearer <access_jwt>` + `HttpOnly` cookie `costforge_refresh`

---

## Currently Wired Endpoints (`v2/backend/src/server.ts`)

| Method | Path | Auth / Role | Request / Query | Response |
|---|---|---|---|---|
| `GET` | `/health` | Public | — | `{"status":"ok","version":"2.0.0-node"}` |
| `GET` | `/ready` | Public | — | `{"status":"ready"}` or `503` |
| `POST` | `/auth/login` | Public (rate limited) | `{email, password}` | `TokenResponse` + sets `HttpOnly` refresh cookie (`NOW()` inserted into `refresh_tokens` & `audit_logs`) |
| `POST` | `/auth/refresh` | Cookie | — | Rotated `TokenResponse` + new cookie (family revoked on replay) |
| `POST` | `/auth/logout` | Cookie | — | `204 No Content`, revokes token, clears cookie |
| `GET` | `/auth/me` | Authenticated | — | `AuthenticatedUser` profile + permissions |
| `GET` | `/work-centres` | Authenticated | — | Array of active work centres |
| `GET` | `/machines` | Authenticated | `page`, `page_size` (max 200), `search` | Paginated machines (no `hourly_rate`) |
| `GET` | `/machines/:id/rates` | Admin / Super Admin (`403` prod) | — | Array of effective-dated `machine_rates` (`hourly_rate::text`) |
| `GET` | `/company/settings` | Admin / Super Admin (`403` prod) | — | Tenant `company_settings` row + `confirmation_status_json` |
| `GET` | `/dashboards/a` | Admin / Super Admin (`403` prod) | `date_from`, `date_to` | Direct cost KPIs (downtime excluded) |
| `GET` | `/dashboards/b` | Admin / Super Admin (`403` prod) | `date_from`, `date_to` | Cost KPIs including allocated breakdown & blockage downtime (`other` excluded by default unless policy=`include_other_in_downtime_allocation`), plus unallocated downtime line. |
| `GET` | `/audit-logs` | Admin / Super Admin (`403` prod) | `page`, `page_size` | Paginated immutable audit trail |

---

## Remaining v1 Endpoints to Port for 100% Route Parity
- Masters writes: `POST /work-centres`, `POST /machines`, `DELETE /machines/:id`, `POST /machines/:id/rates`, `/customers`, `/customer-prices`, `/parts`, `/parts/:id/routings`, `/routings/:id/eligible-machines`, `/routings/:id/cycle-standards`, `/shifts`, `/users`, `PATCH /company/settings`.
- Imports: `/imports/templates/:type`, `/imports/:type/preview`, `/imports/:type/commit`, `/imports/:id/void`, `/imports/history`.
- Costing & Advisor: `POST /costing/recalculate`, `GET /costing/runs/:entryId`, `/analytics/machines`, `/reports/export`, `/alerts`, `/alerts/:id/actions`, `/actions/:id/verify`, `/pilot/*`.
