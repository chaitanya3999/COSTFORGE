# CostForge v1 — 05 Operations, Deployment & Runbook

---

## 1. Environment Variables (`v1/.env.example`)

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `postgresql+psycopg://...` | **PostgreSQL 16 only** (`sqlite://` raises `RuntimeError`) |
| `JWT_SECRET_KEY` | *(change in prod)* | Generate ≥ 64 random bytes (`openssl rand -hex 64`) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `15` | Short-lived access JWT |
| `REFRESH_TOKEN_EXPIRE_DAYS` | `7` | Rotating refresh cookie |
| `COOKIE_SECURE` | `false` (local) | **MUST be `true`** in HTTPS production |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated exact HTTPS origins in prod |
| `LOGIN_RATE_LIMIT_PER_IP_EMAIL` | `5` | Max login attempts/min per IP+email |
| `LOGIN_RATE_LIMIT_PER_IP` | `20` | Max login attempts/min per IP |
| `MAX_IMPORT_BYTES` / `MAX_IMPORT_ROWS` | `10485760` / `10000` | Server-side upload guards |
| `MAX_XLSX_UNCOMPRESSED_BYTES` / `RATIO` / `ENTRIES` | `50MB` / `50` / `100` | Zip-bomb guards |
| `LLM_PROVIDER` / `LLM_API_KEY` | `mock` / *(empty)* | **Server-side only — never expose in `VITE_*`** |
| `VITE_API_BASE_URL` | `http://localhost:8000/api/v1` | Only public non-secret frontend variable |

---

## 2. Production Deployment Checklist

- [ ] Put FastAPI behind Nginx/Caddy/ALB with **HTTPS/TLS 1.2+** and HSTS.
- [ ] Set `COOKIE_SECURE=true`, strong `JWT_SECRET_KEY`, and exact `CORS_ORIGINS`.
- [ ] Run migrations via `alembic upgrade head` **before** rolling out new pods.
- [ ] Change or disable seeded demo accounts (`@samarth.demo`, `@costforge.local`).
- [ ] Use a dedicated non-superuser PostgreSQL role so `FORCE ROW LEVEL SECURITY` cannot be bypassed unintentionally; grant `INSERT, SELECT` only on `audit_logs`.
- [ ] Schedule nightly `docker/backup.sh` (`pg_dump --format=custom`) and test restore quarterly.
- [ ] Use Redis-backed rate limiting when scaling beyond 1 Uvicorn worker.
- [ ] Confirm all **Pending confirmation** items in Company Settings with Production, Maintenance, Quality, and Accounts/Finance.

---

## 3. Monitoring & Logging

- **Liveness:** `GET /api/v1/health` (no DB dependency).
- **Readiness:** `GET /api/v1/ready` (`SELECT 1`; returns `503` if PostgreSQL is down).
- **Structured JSON logs:** Every HTTP request logs `event`, `request_id`, `method`, `path`, `status_code`, `duration_ms`. Passwords, tokens, and customer prices are never logged.

---

## 4. Backup & Restore Runbook

```bash
# Backup
./docker/backup.sh ./backups

# Restore into target DB
pg_restore --clean --if-exists --dbname="$POSTGRES_DB" ./backups/costforge_<TIMESTAMP>.dump
```

---

## 5. CI Pipeline (`.github/workflows/ci.yml`)

Runs automatically on push/PR with a live **PostgreSQL 16** service container:
- **Backend:** `pip install -e ".[dev]"` → `alembic upgrade head` → `ruff check` → `mypy` → `pytest -v` → `pip-audit`
- **Frontend:** `npm ci` → `tsc --noEmit` → `eslint` → `vitest --run` → `npm run build` → `npm audit --audit-level=high`

---

## 6. Known Operational Limitations (v1)

1. Binary `.xlsx`/`.xls` row parsing requires plugging in `openpyxl`/`xlrd` inside `_read_and_validate_upload()` in `app/api/v1/imports.py` (CSV parsing and all OOXML/zip-bomb validations are active).
2. Secondary UI screens (`PartsPage`, `CustomersPage`, `ImportPage`, `AdvisorPage`, `AuditLogPage`, `PilotReconciliationPage`) have live backend APIs ready and placeholder routes in `router.tsx`.
3. In-memory login rate limiter resets on process restart and is per-worker; move to Redis for multi-replica deployments.
