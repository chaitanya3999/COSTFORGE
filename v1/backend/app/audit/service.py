"""Append-only AuditLog writer service."""

from __future__ import annotations

import uuid

from sqlalchemy.orm import Session

from ..auth.rbac import AuthenticatedUser
from ..models.tenancy import AuditLog


def write_audit_log(
    db: Session,
    *,
    company_id: uuid.UUID | None,
    actor: AuthenticatedUser | None,
    actor_email: str | None = None,
    actor_role: str | None = None,
    action: str,
    entity_type: str,
    entity_id: str | None = None,
    before: dict[str, object] | None = None,
    after: dict[str, object] | None = None,
    request_id: str | None = None,
) -> AuditLog:
    """Insert an immutable audit trail entry (DB trigger blocks UPDATE/DELETE)."""
    entry = AuditLog(
        company_id=company_id,
        actor_user_id=actor.id if actor else None,
        actor_email=actor.email if actor else (actor_email or "system"),
        actor_role=actor.role_code if actor else (actor_role or "system"),
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        before_json=before,
        after_json=after,
        request_id=request_id,
    )
    db.add(entry)
    db.flush()
    return entry
