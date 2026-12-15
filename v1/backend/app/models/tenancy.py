"""Tenancy, settings, authentication, RBAC, and append-only audit models."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from ..database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Company(Base):
    __tablename__ = "companies"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    legal_name: Mapped[str] = mapped_column(String(255), nullable=False)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="INR")
    timezone: Mapped[str] = mapped_column(String(64), nullable=False, default="Asia/Kolkata")
    is_demo: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class CompanySettings(Base):
    """Configurable tenant settings (NO duplicate rate_basis; lives per machine_rate)."""

    __tablename__ = "company_settings"

    company_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="CASCADE"), primary_key=True
    )
    price_tax_treatment: Mapped[str] = mapped_column(
        String(32), nullable=False, default="exclusive_of_gst"
    )
    default_price_uom: Mapped[str] = mapped_column(String(32), nullable=False, default="per_piece")
    productive_time_mode: Mapped[str] = mapped_column(
        String(48), nullable=False, default="require_verified_else_estimated"
    )
    quality_cost_treatment: Mapped[str] = mapped_column(
        String(48), nullable=False, default="accepted_only_no_scrap_credit"
    )
    rework_treatment: Mapped[str] = mapped_column(
        String(48), nullable=False, default="exclude_from_accepted"
    )
    downtime_allocation_method: Mapped[str] = mapped_column(
        String(48), nullable=False, default="proportional_productive_minutes"
    )
    other_downtime_policy: Mapped[str] = mapped_column(
        String(48), nullable=False, default="track_separately_exclude_from_allocation"
    )
    unallocated_downtime_policy: Mapped[str] = mapped_column(
        String(48), nullable=False, default="hold_as_unallocated_shift_loss"
    )
    rounding_mode: Mapped[str] = mapped_column(String(24), nullable=False, default="ROUND_HALF_UP")
    currency_decimal_places: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    unit_cost_decimal_places: Mapped[int] = mapped_column(Integer, nullable=False, default=2)
    qty_reconciliation_mode: Mapped[str] = mapped_column(
        String(32), nullable=False, default="strict_error"
    )
    import_commit_mode: Mapped[str] = mapped_column(
        String(32), nullable=False, default="all_or_nothing"
    )
    backdated_recalc_mode: Mapped[str] = mapped_column(
        String(40), nullable=False, default="mark_stale_and_prompt_recalc"
    )
    include_material_cost: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    include_tooling_cost: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Safe default: per-tenant opt-in for external LLM use is FALSE
    external_llm_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    alert_thresholds_json: Mapped[dict[str, object]] = mapped_column(
        JSONB,
        nullable=False,
        default=lambda: {
            "cycle_variance_medium_pct": "10",
            "cycle_variance_high_pct": "20",
            "rejection_rate_pct": "3",
            "downtime_minutes_per_shift": 30,
            "breakdown_repeat_count_7d": 2,
            "material_worsening_delta_pct": "5",
        },
    )
    pilot_validators_json: Mapped[dict[str, object]] = mapped_column(
        JSONB, nullable=False, default=dict
    )
    confirmation_status_json: Mapped[dict[str, str]] = mapped_column(
        JSONB,
        nullable=False,
        default=lambda: {
            "rate_inclusions": "pending_confirmation",
            "price_tax_treatment": "pending_confirmation",
            "productive_time_mode": "pending_confirmation",
            "quality_rework_treatment": "pending_confirmation",
            "downtime_allocation_rules": "pending_confirmation",
            "alert_thresholds": "pending_confirmation",
            "pilot_validators": "pending_confirmation",
        },
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, onupdate=_utcnow
    )


class Role(Base):
    __tablename__ = "roles"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")

    permissions: Mapped[list[Permission]] = relationship(
        secondary="role_permissions", lazy="selectin"
    )


class Permission(Base):
    __tablename__ = "permissions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")


class RolePermission(Base):
    __tablename__ = "role_permissions"

    role_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True
    )
    permission_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True
    )


class User(Base):
    __tablename__ = "users"
    __table_args__ = (UniqueConstraint("company_id", "id", name="uq_users_company_id"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    # Nullable ONLY for platform owner_super_admin
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("roles.id", ondelete="RESTRICT"), nullable=False
    )
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )

    role: Mapped[Role] = relationship(lazy="selectin")


class RefreshToken(Base):
    """Rotating refresh token store (SHA-256 hash only; never plaintext)."""

    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    family_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    replaced_by_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow
    )


class AuditLog(Base):
    """Append-only audit trail (DB trigger rejects UPDATE and DELETE)."""

    __tablename__ = "audit_logs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    actor_email: Mapped[str] = mapped_column(String(255), nullable=False)
    actor_role: Mapped[str] = mapped_column(String(40), nullable=False)
    action: Mapped[str] = mapped_column(String(120), nullable=False, index=True)
    entity_type: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    entity_id: Mapped[str | None] = mapped_column(String(120), nullable=True)
    before_json: Mapped[dict[str, object] | None] = mapped_column(JSONB, nullable=True)
    after_json: Mapped[dict[str, object] | None] = mapped_column(JSONB, nullable=True)
    request_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=_utcnow, index=True
    )
