"""Phase 1c: import_batches, import_row_errors, production_entries, downtime_entries & RLS.

Revision ID: 0002_phase1c_imports
Revises: 0001_phase1a_baseline
Create Date: 2026-12-14
"""

from __future__ import annotations

from alembic import op

from app import models as _models  # noqa: F401
from app.database import Base

revision = "0002_phase1c_imports"
down_revision = "0001_phase1a_baseline"
branch_labels = None
depends_on = None

IMPORT_TABLES = [
    "import_batches",
    "import_row_errors",
    "production_entries",
    "downtime_entries",
]


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(
        bind=bind,
        tables=[Base.metadata.tables[name] for name in IMPORT_TABLES],
    )

    # Duplicate fingerprint partial unique index for active production entries
    op.execute("""
        CREATE UNIQUE INDEX uq_prod_fingerprint_active
        ON production_entries (company_id, row_fingerprint)
        WHERE voided_at IS NULL;
    """)

    # Once-per-machine-per-shift downtime unique index with NULLS NOT DISTINCT
    op.execute("""
        CREATE UNIQUE INDEX uq_downtime_active
        ON downtime_entries (company_id, production_date, shift_id, machine_id, category, reason_code)
        NULLS NOT DISTINCT
        WHERE voided_at IS NULL;
    """)

    for table in IMPORT_TABLES:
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
    for table in reversed(IMPORT_TABLES):
        op.execute(f"DROP POLICY IF EXISTS {table}_tenant_isolation ON {table};")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY;")

    op.execute("DROP INDEX IF EXISTS uq_downtime_active;")
    op.execute("DROP INDEX IF EXISTS uq_prod_fingerprint_active;")

    bind = op.get_bind()
    Base.metadata.drop_all(
        bind=bind,
        tables=[Base.metadata.tables[name] for name in reversed(IMPORT_TABLES)],
    )
