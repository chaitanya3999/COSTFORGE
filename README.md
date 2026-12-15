# CostForge — Manufacturing Costing & Profitability Intelligence

This workspace contains two implementations of the exact same specification in [`docs/`](docs/):

| Folder | Stack | Details |
|---|---|---|
| [`v1/`](v1/) | **Python 3.12+ (FastAPI + SQLAlchemy + Alembic)** + **React 19 (TS Strict)** + **PostgreSQL 16** | Original implementation with 5 Alembic migrations, `argon2-cffi`, full import/costing/dashboard/advisor/pilot APIs, and 31/31 passing Python unit tests. |
| [`v2/`](v2/) | **Node.js (Express 5 + TypeScript Strict + BigInt `Dec`)** + **React 19 (TS Strict)** + **PostgreSQL 16** | Full Node.js/TypeScript port sharing the exact same PostgreSQL 16 schema, RLS policies, costing formulas (`INV-01`–`INV-08`), auth/RBAC, import validators, and advisor safety rules. |
| [`docs/`](docs/) | Shared specifications & Phase 0–5 analysis | `00-understanding.md` through `06-final-audit.md` (`REQ-001`–`REQ-130`). |

See [`v1/README.md`](v1/README.md) or [`v2/README.md`](v2/README.md) for exact run commands.
