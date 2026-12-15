"""Phase 5: pilot_reconciliations table with RLS.

Revision ID: 0005_phase5_pilot
Revises: 0004_phase4_advisor
Create Date: 2026-12-14
"""

from __future__ import annotations

from alembic import op

from app import models as _models  # noqa: F401
from app.database import Base

revision = "0005_phase5_pilot"
down_revision = "0004_phase4_advisor"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind, tables=[Base.metadata.tables["pilot_reconciliations"]])
    op.execute("ALTER TABLE pilot_reconciliations ENABLE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE pilot_reconciliations FORCE ROW LEVEL SECURITY;")
    op.execute("""
        CREATE POLICY pilot_reconciliations_tenant_isolation ON pilot_reconciliations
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
    op.execute("DROP POLICY IF EXISTS pilot_reconciliations_tenant_isolation ON pilot_reconciliations;")
    op.execute("ALTER TABLE pilot_reconciliations NO FORCE ROW LEVEL SECURITY;")
    op.execute("ALTER TABLE pilot_reconciliations DISABLE ROW LEVEL SECURITY;")
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind, tables=[Base.metadata.tables["pilot_reconciliations"]])
