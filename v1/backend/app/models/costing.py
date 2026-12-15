"""Costing result & unallocated downtime loss models (PostgreSQL 16, NUMERIC(18,6)).

CRITICAL: costing_results stores SETUP-LEVEL costs ONLY — NEVER revenue, profit, or margin.
Revenue/profit/margin are computed strictly at part level using the final routing op's accepted qty.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class CostingResult(Base):
    __tablename__ = "costing_results"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_costing_results_company_id"),
        ForeignKeyConstraint(
            ["company_id", "production_entry_id"],
            ["production_entries.company_id", "production_entries.id"],
            ondelete="RESTRICT",
            name="fk_costing_results_entry_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    production_entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), nullable=False, index=True
    )
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    shift_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    routing_operation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    engine_version: Mapped[str] = mapped_column(String(32), nullable=False)
    machine_rate_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    cycle_standard_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    hourly_rate_used: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    standard_cycle_sec: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    actual_cycle_sec: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    cycle_variance_sec: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    cycle_variance_pct: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    standard_cost_per_piece: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    actual_direct_cost_per_piece: Mapped[Decimal | None] = mapped_column(
        Numeric(18, 6), nullable=True
    )
    batch_direct_cost: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    rework_pool_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    scrap_value: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    productive_seconds_used: Mapped[int | None] = mapped_column(Integer, nullable=True)
    productive_time_source: Mapped[str] = mapped_column(String(40), nullable=False)
    allocated_breakdown_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    allocated_blockage_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    allocated_other_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    allocated_downtime_total: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    batch_total_cost: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    data_quality: Mapped[str] = mapped_column(String(24), nullable=False)
    quality_notes_json: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    settings_snapshot_json: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, default=dict
    )
    is_stale: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    superseded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class UnallocatedDowntimeLossRow(Base):
    """Stores machine/shift downtime that could not be allocated (0 eligible productive minutes)."""

    __tablename__ = "unallocated_downtime_losses"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    shift_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    breakdown_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    blockage_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    other_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    total_unallocated_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    tracked_other_excluded_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    reason: Mapped[str] = mapped_column(String(80), nullable=False)
    superseded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
