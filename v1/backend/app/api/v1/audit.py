"""Audit log query API (Admin & Super Admin only; append-only enforced by DB)."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...auth.rbac import (
    ROLE_COMPANY_ADMIN,
    ROLE_SUPER_ADMIN,
    AuthenticatedUser,
    require_roles,
)
from ...database import get_db
from ...models.tenancy import AuditLog

router = APIRouter(prefix="/audit-logs", tags=["audit"])


class AuditLogItem(BaseModel):
    id: str
    company_id: str | None
    actor_email: str
    actor_role: str
    action: str
    entity_type: str
    entity_id: str | None
    before_json: dict[str, object] | None
    after_json: dict[str, object] | None
    request_id: str | None
    created_at: datetime


class PaginatedAuditLogs(BaseModel):
    items: list[AuditLogItem]
    total: int
    page: int
    page_size: int
    total_pages: int


@router.get("", response_model=PaginatedAuditLogs)
def list_audit_logs(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    action: str | None = Query(default=None),
    entity_type: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> PaginatedAuditLogs:
    stmt = select(AuditLog)
    count_stmt = select(func.count()).select_from(AuditLog)

    if user.role_code != ROLE_SUPER_ADMIN or user.effective_company_id is not None:
        stmt = stmt.where(AuditLog.company_id == user.effective_company_id)
        count_stmt = count_stmt.where(AuditLog.company_id == user.effective_company_id)
    if action:
        stmt = stmt.where(AuditLog.action == action)
        count_stmt = count_stmt.where(AuditLog.action == action)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
        count_stmt = count_stmt.where(AuditLog.entity_type == entity_type)

    total = int(db.scalar(count_stmt) or 0)
    rows = list(
        db.scalars(
            stmt.order_by(AuditLog.created_at.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
    )
    total_pages = max(1, (total + page_size - 1) // page_size)

    return PaginatedAuditLogs(
        items=[
            AuditLogItem(
                id=str(row.id),
                company_id=str(row.company_id) if row.company_id else None,
                actor_email=row.actor_email,
                actor_role=row.actor_role,
                action=row.action,
                entity_type=row.entity_type,
                entity_id=row.entity_id,
                before_json=row.before_json,
                after_json=row.after_json,
                request_id=row.request_id,
                created_at=row.created_at,
            )
            for row in rows
        ],
        total=total,
        page=page,
        page_size=page_size,
        total_pages=total_pages,
    )
