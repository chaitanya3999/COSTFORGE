"""Phase 1a baseline: tenancy, auth, RBAC, append-only audit, masters, EXCLUDE & RLS.

Revision ID: 0001_phase1a_baseline
Revises:
Create Date: 2026-12-14
"""

from __future__ import annotations

from alembic import op

from app import models as _models  # noqa: F401
from app.database import Base

revision = "0001_phase1a_baseline"
down_revision = None
branch_labels = None
depends_on = None

TENANT_TABLES = [
    "work_centres",
    "machines",
    "machine_rates",
    "customers",
    "parts",
    "customer_prices",
    "routing_operations",
    "eligible_machines",
    "cycle_time_standards",
    "shifts",
    "company_settings",
]


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist;")

    # Use SQLAlchemy metadata creation inside Alembic for clean schema parity
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)

    # ── Non-overlapping effective-date EXCLUDE constraints ───────────────
    op.execute("""
        ALTER TABLE machine_rates
        ADD CONSTRAINT ex_machine_rates_no_overlap
        EXCLUDE USING gist (
            company_id WITH =,
            machine_id WITH =,
            daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
        );
    """)
    op.execute("""
        ALTER TABLE customer_prices
        ADD CONSTRAINT ex_customer_prices_no_overlap
        EXCLUDE USING gist (
            company_id WITH =,
            customer_id WITH =,
            part_id WITH =,
            daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
        );
    """)
    op.execute("""
        ALTER TABLE routing_operations
        ADD CONSTRAINT ex_routing_ops_no_overlap
        EXCLUDE USING gist (
            company_id WITH =,
            part_id WITH =,
            setup_code WITH =,
            daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
        );
    """)
    op.execute("""
        ALTER TABLE cycle_time_standards
        ADD CONSTRAINT ex_cycle_standards_no_overlap
        EXCLUDE USING gist (
            company_id WITH =,
            routing_operation_id WITH =,
            COALESCE(machine_id, '00000000-0000-0000-0000-000000000000'::uuid) WITH =,
            daterange(effective_from, COALESCE(effective_to, 'infinity'::date), '[]') WITH &&
        );
    """)

    # ── DB-enforced append-only audit_logs trigger ───────────────────────
    op.execute("""
        CREATE OR REPLACE FUNCTION enforce_audit_logs_append_only()
        RETURNS TRIGGER AS $$
        BEGIN
            RAISE EXCEPTION 'audit_logs is append-only; % is prohibited', TG_OP;
        END;
        $$ LANGUAGE plpgsql;
    """)
    op.execute("""
        CREATE TRIGGER trg_audit_logs_immutable
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION enforce_audit_logs_append_only();
    """)

    # ── PostgreSQL Row-Level Security (defence in depth) ─────────────────
    for table in TENANT_TABLES:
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
    for table in reversed(TENANT_TABLES):
        op.execute(f"DROP POLICY IF EXISTS {table}_tenant_isolation ON {table};")
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY;")
        op.execute(f"ALTER TABLE {table} DISABLE ROW LEVEL SECURITY;")

    op.execute("DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;")
    op.execute("DROP FUNCTION IF EXISTS enforce_audit_logs_append_only();")

    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
