"""SQLAlchemy 2.0 PostgreSQL engine, session factory, and RLS tenant context helpers."""

from __future__ import annotations

import uuid
from collections.abc import Generator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    """Base declarative class for all CostForge PostgreSQL models."""


def _make_engine():
    settings = get_settings()
    if settings.database_url.startswith("sqlite"):
        raise RuntimeError(
            "SQLite is explicitly forbidden. CostForge requires PostgreSQL 16 for NUMERIC "
            "fidelity, EXCLUDE constraints, NULLS NOT DISTINCT, and Row-Level Security."
        )
    return create_engine(
        settings.database_url,
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=20,
    )


engine = _make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    """Yield a database session, rolling back on error."""
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def set_rls_tenant(db: Session, company_id: uuid.UUID | None) -> None:
    """Bind the PostgreSQL session-local RLS tenant variable for the current transaction.

    Super Admin bypass routes explicitly clear it or set the audited target company_id.
    """
    value = str(company_id) if company_id is not None else ""
    db.execute(
        text("SELECT set_config('app.current_company_id', :cid, true)"),
        {"cid": value},
    )


def set_rls_super_admin_bypass(db: Session, enabled: bool) -> None:
    """Explicitly enable/disable audited Super Admin RLS bypass inside a transaction."""
    db.execute(
        text("SELECT set_config('app.bypass_rls', :flag, true)"),
        {"flag": "on" if enabled else "off"},
    )
