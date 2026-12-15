"""AI Advisor alerts & Assign -> Verify action workflow API routes.

Strict production_user redaction:
- Hides all price-sensitive alerts (is_price_sensitive = True).
- Strips estimated_opportunity_note and any financial keys in source_metrics_json.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import (
    ROLE_COMPANY_ADMIN,
    ROLE_PRODUCTION_USER,
    ROLE_SUPER_ADMIN,
    AuthenticatedUser,
    get_current_user,
    redact_for_production_user,
    require_roles,
)
from ...database import get_db
from ...models.advisor import ActionItem, Alert

router = APIRouter(tags=["advisor"])


def _require_tenant_id(user: AuthenticatedUser) -> uuid.UUID:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    return user.effective_company_id


class ActionCreate(BaseModel):
    title: str = Field(min_length=3, max_length=255)
    description: str = ""
    owner_user_id: str
    due_date: date


class ActionVerifyRequest(BaseModel):
    outcome: str = Field(pattern="^(verified_improved|verified_no_change)$")
    verification_notes: str = Field(min_length=3, max_length=1000)
    verification_snapshot: dict[str, object] = Field(default_factory=dict)


@router.get("/alerts")
def list_alerts(
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    cid = _require_tenant_id(user)
    stmt = select(Alert).where(Alert.company_id == cid)
    if user.role_code == ROLE_PRODUCTION_USER:
        stmt = stmt.where(Alert.is_price_sensitive.is_(False))
    rows = list(db.scalars(stmt.order_by(Alert.last_material_change_at.desc())))

    results: list[dict[str, object]] = []
    for a in rows:
        item: dict[str, object] = {
            "id": str(a.id),
            "category": a.category,
            "severity": a.severity,
            "title": a.title,
            "confirmed_finding": a.confirmed_finding,
            "hypotheses": a.hypotheses_json,
            "recommended_actions": a.recommended_actions_json,
            "estimated_opportunity_note": a.estimated_opportunity_note,
            "source_metrics": a.source_metrics_json,
            "llm_provider": a.llm_provider,
            "llm_validation_status": a.llm_validation_status,
            "status": a.status,
            "occurrence_count": a.occurrence_count,
            "first_detected_at": a.first_detected_at.isoformat(),
            "last_material_change_at": a.last_material_change_at.isoformat(),
        }
        if user.role_code == ROLE_PRODUCTION_USER:
            item = redact_for_production_user(item)
        results.append(item)
    return results


@router.post("/alerts/{alert_id}/actions", status_code=status.HTTP_201_CREATED)
def assign_action(
    alert_id: str,
    payload: ActionCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    cid = _require_tenant_id(user)
    alert = db.scalar(
        select(Alert).where(Alert.company_id == cid, Alert.id == uuid.UUID(alert_id))
    )
    if alert is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alert not found")

    action = ActionItem(
        company_id=cid,
        alert_id=alert.id,
        title=payload.title.strip(),
        description=payload.description.strip(),
        owner_user_id=uuid.UUID(payload.owner_user_id),
        due_date=payload.due_date,
        status="assigned",
        baseline_snapshot_json=alert.source_metrics_json,
    )
    alert.status = "assigned"
    db.add(action)
    db.flush()
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="advisor.action_assign",
        entity_type="action_item",
        entity_id=str(action.id),
        after={"alert_id": alert_id, "owner_user_id": payload.owner_user_id, "due_date": str(payload.due_date)},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": str(action.id), "status": action.status}


@router.post("/actions/{action_id}/verify")
def verify_action(
    action_id: str,
    payload: ActionVerifyRequest,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    cid = _require_tenant_id(user)
    action = db.scalar(
        select(ActionItem).where(
            ActionItem.company_id == cid, ActionItem.id == uuid.UUID(action_id)
        )
    )
    if action is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action item not found")

    alert = db.get(Alert, action.alert_id)
    action.status = payload.outcome
    action.verification_notes = payload.verification_notes
    action.verification_snapshot_json = payload.verification_snapshot
    action.verified_by = user.id
    action.verified_at = datetime.now(timezone.utc)
    if alert is not None:
        alert.status = payload.outcome

    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="advisor.action_verify",
        entity_type="action_item",
        entity_id=action_id,
        after={"outcome": payload.outcome, "notes": payload.verification_notes},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"id": str(action.id), "status": action.status}
