# CostForge v2 — Production Documentation Index (Node.js / Express 5 + React 19)

Complete production engineering documentation for **`/v2/`**:

1. [01-system-architecture.md](01-system-architecture.md) — system architecture, Mermaid diagram, Node.js backend & React frontend module maps, TypeScript configuration notes.
2. [02-database-schema-and-security.md](02-database-schema-and-security.md) — shared PostgreSQL 16 schema rules, explicit `NOW()` rule for raw SQL, 3-layer tenant isolation, Argon2id/JWT/refresh rotation, RBAC & redaction.
3. [03-api-reference.md](03-api-reference.md) — currently wired Express 5 REST API reference and remaining endpoints to port for 100% `v1` parity.
4. [04-costing-and-advisor-logic.md](04-costing-and-advisor-logic.md) — exact `BigInt` fixed-point `Dec` engine (`10^12` scale), verified costing invariants, advisor hardening, and import helpers.
5. [05-operations-deployment-and-runbook.md](05-operations-deployment-and-runbook.md) — environment variables, exact run/test commands, troubleshooting reference, and production hardening checklist.

Shared Phase 0–5 specifications: [`../../docs/analysis/`](../../docs/analysis/) · v1 vs v2 comparison: [`../../docs/v1-vs-v2-comparison.md`](../../docs/v1-vs-v2-comparison.md).
