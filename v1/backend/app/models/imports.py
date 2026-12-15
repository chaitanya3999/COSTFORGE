"""Import batches, row errors, production entries, and downtime entries (PostgreSQL 16)."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time, timezone
from decimal import Decimal

from sqlalchemy import (
    Date,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Numeric,
    String,
    Text,
    Time,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class ImportBatch(Base):
    __tablename__ = "import_batches"
    __table_args__ = (UniqueConstraint("company_id", "id", name="uq_import_batches_company_id"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    import_type: Mapped[str] = mapped_column(String(24), nullable=False)  # production | downtime
    file_name: Mapped[str] = mapped_column(String(255), nullable=False)
    file_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(
        String(24), nullable=False, default="previewed"
    )  # previewed | committed | voided | failed
    total_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    valid_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    duplicate_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    commit_mode: Mapped[str] = mapped_column(String(32), nullable=False, default="all_or_nothing")
    replaces_batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    uploaded_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    voided_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    committed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ImportRowError(Base):
    __tablename__ = "import_row_errors"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    batch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    row_number: Mapped[int] = mapped_column(Integer, nullable=False)
    column_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)  # error | warning | duplicate
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    raw_row_json: Mapped[dict[str, object] | None] = mapped_column(JSONB, nullable=True)

    __table_args__ = (
        ForeignKeyConstraint(
            ["company_id", "batch_id"],
            ["import_batches.company_id", "import_batches.id"],
            ondelete="CASCADE",
            name="fk_import_row_errors_batch_tenant",
        ),
    )


class ProductionEntry(Base):
    __tablename__ = "production_entries"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_production_entries_company_id"),
        ForeignKeyConstraint(
            ["company_id", "import_batch_id"],
            ["import_batches.company_id", "import_batches.id"],
            ondelete="RESTRICT",
            name="fk_prod_entries_batch_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "shift_id"],
            ["shifts.company_id", "shifts.id"],
            ondelete="RESTRICT",
            name="fk_prod_entries_shift_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "machine_id"],
            ["machines.company_id", "machines.id"],
            ondelete="RESTRICT",
            name="fk_prod_entries_machine_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "part_id"],
            ["parts.company_id", "parts.id"],
            ondelete="RESTRICT",
            name="fk_prod_entries_part_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "routing_operation_id"],
            ["routing_operations.company_id", "routing_operations.id"],
            ondelete="RESTRICT",
            name="fk_prod_entries_routing_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    import_batch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    shift_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    routing_operation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    run_start: Mapped[time] = mapped_column(Time, nullable=False)
    run_end: Mapped[time] = mapped_column(Time, nullable=False)
    elapsed_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    productive_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    productive_time_source: Mapped[str] = mapped_column(
        String(40), nullable=False, default="missing"
    )
    setup_changeover_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_produced_qty: Mapped[int] = mapped_column(Integer, nullable=False)
    accepted_qty: Mapped[int] = mapped_column(Integer, nullable=False)
    rejected_qty: Mapped[int] = mapped_column(Integer, nullable=False)
    rework_qty: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rejection_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    scrap_value: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    tool_changes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    material_cost: Mapped[Decimal] = mapped_column(
        Numeric(18, 6), nullable=False, default=Decimal("0")
    )
    operator_note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    row_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class DowntimeEntry(Base):
    """Once-per-machine-per-shift downtime record (NULLS NOT DISTINCT unique index)."""

    __tablename__ = "downtime_entries"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_downtime_entries_company_id"),
        ForeignKeyConstraint(
            ["company_id", "import_batch_id"],
            ["import_batches.company_id", "import_batches.id"],
            ondelete="RESTRICT",
            name="fk_downtime_entries_batch_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "shift_id"],
            ["shifts.company_id", "shifts.id"],
            ondelete="RESTRICT",
            name="fk_downtime_entries_shift_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "machine_id"],
            ["machines.company_id", "machines.id"],
            ondelete="RESTRICT",
            name="fk_downtime_entries_machine_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    import_batch_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    production_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    shift_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(24), nullable=False)  # breakdown|blockage|other
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    reason_code: Mapped[str | None] = mapped_column(String(64), nullable=True)
    reason_description: Mapped[str | None] = mapped_column(String(500), nullable=True)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
