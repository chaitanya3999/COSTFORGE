"""Pilot reconciliation & validator sign-off model (PostgreSQL 16, NUMERIC(18,6))."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Numeric,
    String,
    Text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class PilotReconciliation(Base):
    __tablename__ = "pilot_reconciliations"
    __table_args__ = (
        ForeignKeyConstraint(
            ["company_id", "production_entry_id"],
            ["production_entries.company_id", "production_entries.id"],
            ondelete="RESTRICT",
            name="fk_pilot_recon_entry_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    production_entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False, index=True
    )
    metric_name: Mapped[str] = mapped_column(String(80), nullable=False)
    system_value: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    manual_value: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    variance: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    within_tolerance: Mapped[bool] = mapped_column(Boolean, nullable=False)
    validator_role: Mapped[str] = mapped_column(String(40), nullable=False)
    validator_name: Mapped[str] = mapped_column(String(120), nullable=False)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    checked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
