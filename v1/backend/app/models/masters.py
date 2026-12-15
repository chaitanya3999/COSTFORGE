"""Master data SQLAlchemy models with composite tenant FKs & NUMERIC(18,6)."""

from __future__ import annotations

import uuid
from datetime import date, datetime, time, timezone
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
    Text,
    Time,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class WorkCentre(Base):
    __tablename__ = "work_centres"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_work_centres_company_id"),
        UniqueConstraint("company_id", "code", name="uq_work_centres_company_code"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    code: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Machine(Base):
    __tablename__ = "machines"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_machines_company_id"),
        UniqueConstraint("company_id", "code", name="uq_machines_company_code"),
        ForeignKeyConstraint(
            ["company_id", "work_centre_id"],
            ["work_centres.company_id", "work_centres.id"],
            ondelete="RESTRICT",
            name="fk_machines_work_centre_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    work_centre_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="active")
    active_from: Mapped[date] = mapped_column(Date, nullable=False, default=date.today)
    active_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MachineRate(Base):
    """Effective-dated hourly rate. includes_downtime_allowance is single source of truth."""

    __tablename__ = "machine_rates"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_machine_rates_company_id"),
        ForeignKeyConstraint(
            ["company_id", "machine_id"],
            ["machines.company_id", "machines.id"],
            ondelete="RESTRICT",
            name="fk_machine_rates_machine_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    hourly_rate: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    includes_downtime_allowance: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False
    )
    rate_inclusions_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class Customer(Base):
    __tablename__ = "customers"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_customers_company_id"),
        UniqueConstraint("company_id", "code", name="uq_customers_company_code"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    contact_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Part(Base):
    __tablename__ = "parts"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_parts_company_id"),
        UniqueConstraint("company_id", "code", name="uq_parts_company_code"),
        ForeignKeyConstraint(
            ["company_id", "customer_id"],
            ["customers.company_id", "customers.id"],
            ondelete="RESTRICT",
            name="fk_parts_customer_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    unit_of_measure: Mapped[str] = mapped_column(String(32), nullable=False, default="pcs")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CustomerPrice(Base):
    __tablename__ = "customer_prices"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_customer_prices_company_id"),
        ForeignKeyConstraint(
            ["company_id", "customer_id"],
            ["customers.company_id", "customers.id"],
            ondelete="RESTRICT",
            name="fk_customer_prices_customer_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "part_id"],
            ["parts.company_id", "parts.id"],
            ondelete="RESTRICT",
            name="fk_customer_prices_part_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    selling_price: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    unit_of_measure: Mapped[str] = mapped_column(String(32), nullable=False, default="pcs")
    tax_treatment: Mapped[str] = mapped_column(
        String(32), nullable=False, default="exclusive_of_gst"
    )
    gst_rate_pct: Mapped[Decimal] = mapped_column(Numeric(6, 2), nullable=False, default=Decimal("0"))
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class RoutingOperation(Base):
    """Versioned multi-setup routing operation per part."""

    __tablename__ = "routing_operations"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_routing_operations_company_id"),
        ForeignKeyConstraint(
            ["company_id", "part_id"],
            ["parts.company_id", "parts.id"],
            ondelete="RESTRICT",
            name="fk_routing_ops_part_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "work_centre_id"],
            ["work_centres.company_id", "work_centres.id"],
            ondelete="RESTRICT",
            name="fk_routing_ops_wc_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    part_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    work_centre_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    setup_code: Mapped[str] = mapped_column(String(64), nullable=False)
    setup_name: Mapped[str] = mapped_column(String(255), nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class EligibleMachine(Base):
    __tablename__ = "eligible_machines"
    __table_args__ = (
        UniqueConstraint(
            "company_id",
            "routing_operation_id",
            "machine_id",
            name="uq_eligible_machine_op",
        ),
        ForeignKeyConstraint(
            ["company_id", "routing_operation_id"],
            ["routing_operations.company_id", "routing_operations.id"],
            ondelete="RESTRICT",
            name="fk_eligible_op_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "machine_id"],
            ["machines.company_id", "machines.id"],
            ondelete="RESTRICT",
            name="fk_eligible_machine_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    routing_operation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    machine_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    is_preferred: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)


class CycleTimeStandard(Base):
    """Versioned standard cycle time (machine_id NULL = operation default)."""

    __tablename__ = "cycle_time_standards"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_cycle_standards_company_id"),
        ForeignKeyConstraint(
            ["company_id", "routing_operation_id"],
            ["routing_operations.company_id", "routing_operations.id"],
            ondelete="RESTRICT",
            name="fk_cycle_std_op_tenant",
        ),
        ForeignKeyConstraint(
            ["company_id", "machine_id"],
            ["machines.company_id", "machines.id"],
            ondelete="RESTRICT",
            name="fk_cycle_std_machine_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    routing_operation_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    machine_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    standard_cycle_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    effective_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class Shift(Base):
    __tablename__ = "shifts"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_shifts_company_id"),
        UniqueConstraint("company_id", "code", name="uq_shifts_company_code"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    code: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    start_time: Mapped[time] = mapped_column(Time, nullable=False)
    end_time: Mapped[time] = mapped_column(Time, nullable=False)
    break_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    nominal_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=480)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
