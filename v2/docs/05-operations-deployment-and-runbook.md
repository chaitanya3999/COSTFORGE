# CostForge v2 — 05 Operations, Deployment & Runbook

---

## 1. Environment Variables (`v2/.env.example`)

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8000` | Express HTTP port |
| `DATABASE_URL` | `postgresql://...` | **PostgreSQL 16 only** (`sqlite://` throws at startup) |
| `JWT_SECRET_KEY` | *(change in prod)* | ≥ 16 chars (use ≥ 64 random bytes in production) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `15` | Access JWT lifetime |
| `REFRESH_TOKEN_EXPIRE_DAYS` | `7` | Refresh cookie lifetime |
| `COOKIE_SECURE` | `false` (local) | **MUST be `true`** over HTTPS in production |
| `CORS_ORIGINS` | `http://localhost:5173` | Exact allowed frontend origins |
| `LOGIN_RATE_LIMIT_PER_IP_EMAIL` | `5` | Attempts/min per IP+email |
| `LOGIN_RATE_LIMIT_PER_IP` | `20` | Attempts/min per IP |
| `VITE_API_BASE_URL` | `http://localhost:8000/api/v1` | Frontend public API base URL |

---

## 2. Exact Local Run Commands

### Backend (`:8000`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
cp ../.env.example .env
npm install
npm run dev
```

### Frontend (`:5173`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/frontend
npm install
npm run dev
```

### Verify Type-Check & Tests
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
npx tsc --noEmit
node --test tests/*.test.ts
```

---

## 3. Troubleshooting Reference

| Symptom | Cause | Fix |
|---|---|---|
| `500 Internal server error` on login | Raw SQL `INSERT` omitted `created_at` (tables created by v1 SQLAlchemy have no DB `DEFAULT NOW()`) | Fixed: explicit `NOW()` added in `audit/service.ts` and `server.ts`. |
| `400` on `/machines` or `/work-centres` as Super Admin | Super Admin has `company_id = NULL` and no `X-Company-Id` header | Fixed: `rbac.ts` defaults Super Admin to first active company (`SAMARTH_DEMO`). |
| `404` on `/dashboards/a` or `/dashboards/b` | Route missing in initial v2 scaffold | Fixed: both routes added to `server.ts`. |
| `TS5097` `.ts` import errors | Missing `allowImportingTsExtensions` | Fixed in `v2/backend/tsconfig.json`. |

---

## 4. Production Hardening Checklist

- [ ] Terminate TLS 1.2+ at reverse proxy; set `COOKIE_SECURE=true` and strong `JWT_SECRET_KEY`.
- [ ] Run backend with a non-superuser PostgreSQL role so `FORCE ROW LEVEL SECURITY` always applies.
- [ ] Move login rate limiting to Redis for multi-instance deployments.
- [ ] Schedule nightly `pg_dump --format=custom` backups (reuse `v1/docker/backup.sh`).
- [ ] Change/disable seeded demo credentials before production go-live.
