# CostForge v2 — React 19 + Node.js (Express + TypeScript) + PostgreSQL 16

Node.js/TypeScript implementation of **CostForge** sharing exact specification, costing formulas, PostgreSQL 16 schema, RLS/composite FK security, and API contracts with `v1/`.

## Exact Run Commands (Local — No Docker)

Ensure PostgreSQL 16 is running and initialized (shared `costforge` database created during `v1` already has all tables, RLS policies, `EXCLUDE` constraints, append-only `audit_logs` trigger, and 41-machine demo seed!).

### Terminal 1 — Node.js Backend (`:8000`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
cp ../.env.example .env
npm install
npm run dev
```

### Terminal 2 — React 19 Frontend (`:5173`)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/frontend
npm install
npm run dev
```

## Run Pure Unit Tests (Zero External Dependencies)
```bash
cd /Users/chaitanya/Codding/COSTFORGE/v2/backend
node --test tests/*.test.ts
```

## Demo Credentials (same seeded PostgreSQL DB)
- Company Admin: `admin@samarth.demo` / `ChangeMe!123`
- Production User: `shift@samarth.demo` / `ChangeMe!123`
- Super Admin: `superadmin@costforge.local` / `ChangeMe!123`
