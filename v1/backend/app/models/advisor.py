"""AI Advisor Alert & ActionItem models (PostgreSQL 16)."""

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
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Alert(Base):
    __tablename__ = "alerts"
    __table_args__ = (
        UniqueConstraint("company_id", "id", name="uq_alerts_company_id"),
        UniqueConstraint("company_id", "fingerprint", name="uq_alerts_company_fingerprint"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    category: Mapped[str] = mapped_column(String(40), nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    confirmed_finding: Mapped[str] = mapped_column(Text, nullable=False)
    hypotheses_json: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    recommended_actions_json: Mapped[list[str]] = mapped_column(JSONB, nullable=False, default=list)
    estimated_opportunity_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_metrics_json: Mapped[dict[str, object]] = mapped_column(JSONB, nullable=False, default=dict)
    metric_value: Mapped[Decimal] = mapped_column(Numeric(18, 6), nullable=False)
    baseline_value: Mapped[Decimal | None] = mapped_column(Numeric(18, 6), nullable=True)
    llm_provider: Mapped[str] = mapped_column(String(64), nullable=False, default="template_mock")
    llm_validation_status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="disabled"
    )
    is_price_sensitive: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="open")
    occurrence_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    first_detected_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
    last_material_change_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class ActionItem(Base):
    __tablename__ = "action_items"
    __table_args__ = (
        ForeignKeyConstraint(
            ["company_id", "alert_id"],
            ["alerts.company_id", "alerts.id"],
            ondelete="CASCADE",
            name="fk_action_items_alert_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    alert_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    owner_user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    due_date: Mapped[date] = mapped_column(Date, nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="assigned")
    baseline_snapshot_json: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, default=dict
    )
    verification_snapshot_json: Mapped[dict[str, object] | None] = mapped_column(
        JSONB, nullable=True
    )
    verification_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    verified_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    verified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )
