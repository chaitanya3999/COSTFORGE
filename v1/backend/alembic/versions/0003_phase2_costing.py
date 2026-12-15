"""Phase 2: costing_results and unallocated_downtime_losses tables with RLS.

Revision ID: 0003_phase2_costing
Revises: 0002_phase1c_imports
Create Date: 2026-12-14
"""

from __future__ import annotations

from alembic import op

from app import models as _models  # noqa: F401
from app.database import Base

revision = "0003_phase2_costing"
down_revision = "0002_phase1c_imports"
branch_labels = None
depends_on = None

COSTING_TABLES = [
    "costing_results",
    "unallocated_downtime_losses",
]


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(
        bind=bind,
        tables=[Base.metadata.tables[name] for name in COSTING_TABLES],
    )
    for table in COSTING_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY;")
        op.execute(f"""
            CREATE POLICY {table}_tenant_isolation ON {table}
            USING (
                current_setting('app.bypass_rls', true) = 'on'
                OR company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid
            )
            WITH CHECK (
                current_setting('app.bypass_rls', true) = 'on'
                OR company_id = NULLIF(current_setting('app.current_company_id', true), '')::uuid
            );
        """)


def downgrade() -> None:
    for table in reversed(COSTING_TABLES):
        op.execute(f"DROP POLICY IF EXISTS {table}_tenant_isolation ON {table};")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY;")

    bind = op.get_bind()
    Base.metadata.drop_all(
        bind=bind,
        tables=[Base.metadata.tables[name] for name in reversed(COSTING_TABLES)],
    )
