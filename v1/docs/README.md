# CostForge v1 — Production Documentation Index (Python / FastAPI + React 19)

Complete production engineering documentation for **`/v1/`**:

1. [01-system-architecture.md](01-system-architecture.md) — system architecture, Mermaid diagram, backend & frontend layer maps, key architectural decisions.
2. [02-database-schema-and-security.md](02-database-schema-and-security.md) — PostgreSQL 16 schema catalog (`0001`–`0005`), composite FKs, `EXCLUDE`, `NULLS NOT DISTINCT`, `FORCE RLS`, append-only `audit_logs` trigger, Argon2id/JWT/refresh rotation, RBAC & redaction matrix.
3. [03-api-reference.md](03-api-reference.md) — complete REST API catalog (`/api/v1`), pagination, error envelope, auth & role rules.
4. [04-costing-and-advisor-logic.md](04-costing-and-advisor-logic.md) — `Decimal` engine guarantees, golden vector, invariants `INV-01`–`INV-08`, AI Advisor deduplication, prompt-injection defence & numeric validator.
5. [05-operations-deployment-and-runbook.md](05-operations-deployment-and-runbook.md) — environment variables, production deployment checklist, monitoring (`/health`, `/ready`), backups/restore, CI pipeline, and known limitations.

Shared Phase 0–5 specifications: [`../../docs/analysis/`](../../docs/analysis/) · v1 vs v2 comparison: [`../../docs/v1-vs-v2-comparison.md`](../../docs/v1-vs-v2-comparison.md).
