# CostForge — Manufacturing Costing & Profitability Intelligence

Multi-tenant B2B SaaS platform connecting shop-floor production execution, machine hourly rates, versioned multi-setup part routings, customer selling prices, downtime allocation, and a deterministic AI Improvement Advisor.

> **Disclaimer:** Seeded demo data for *Samarth Industries (Demo)* (9 CNC + 32 VMC = 41 machines) is strictly illustrative. Never treat demo values as measured plant performance.

---

## Documentation & Specifications

All Phase 0 specifications and traceability artifacts live under [`docs/analysis/`](docs/analysis/):

- `00-understanding.md` — product scope, roles, implemented vs. proposed, explicit non-guarantees
- `01-requirements-traceability.md` — numbered traceability matrix (`REQ-001`–`REQ-130`)
- `02-conflicts-and-gaps.md` — conflicts, visual p. 8 inspection notes, and `(assumed)` configurable defaults
- `03-architecture.md` — target architecture, PostgreSQL 16 RLS/FK/`EXCLUDE` design, auth, CI/ops
- `04-costing-specification.md` — exact formulas, worked examples, and invariants (`INV-01`–`INV-08`)
- `05-import-template-spec.md` — CSV/XLSX/XLS schemas, zip-bomb checks, overlap/capacity rules, void/correct flow
- `06-final-audit.md` — honest Phase 5 audit report

---

## Quick Start (Docker Compose — PostgreSQL 16 + FastAPI + Vite)

```bash
cp .env.example .env
# Edit .env with strong local/prod secrets (never commit .env)
docker compose up --build
```

- **Backend API & OpenAPI Docs:** http://localhost:8000/docs
- **Health / Readiness:** http://localhost:8000/api/v1/health · http://localhost:8000/api/v1/ready
- **Frontend App:** http://localhost:5173

### Seed Demo Data (41 Machines: 9 CNC + 32 VMC)

```bash
docker compose exec backend python -m app.seed
```

Demo accounts (change password immediately outside local dev):
- Super Admin: `superadmin@costforge.local` / `ChangeMe!123`
- Company Admin: `admin@samarth.demo` / `ChangeMe!123`
- Production User (no prices/profitability): `shift@samarth.demo` / `ChangeMe!123`

---

## Running Pure Unit Tests (Zero External Dependencies)

```bash
python3 -m compileall -q backend/app backend/alembic backend/tests
python3 -m unittest discover -s backend/tests -v
```

Full CI suite (PostgreSQL 16 service container, Alembic migrate, `ruff`, `mypy`, `pytest`, `pip-audit`, frontend `tsc`, `eslint`, `vitest`, `build`, `npm audit`) is defined in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

---

## Backups (PostgreSQL)

```bash
./docker/backup.sh ./backups
```
Restore instructions are printed by the script (`pg_restore --clean --if-exists`).
