"""Pilot reconciliation & validator sign-off checklist API (Admin / Super Admin only)."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, AuthenticatedUser, require_roles
from ...database import get_db
from ...models.pilot import PilotReconciliation
from ...models.tenancy import CompanySettings

router = APIRouter(prefix="/pilot", tags=["pilot"])

DEFAULT_TOLERANCE = Decimal("0.01")


class ReconciliationCreate(BaseModel):
    production_entry_id: str
    metric_name: str = Field(min_length=2, max_length=80)
    system_value: Decimal
    manual_value: Decimal
    tolerance: Decimal = Field(default=DEFAULT_TOLERANCE, ge=Decimal("0"))
    validator_role: str = Field(pattern="^(production|maintenance|quality|finance)$")
    validator_name: str = Field(min_length=2, max_length=120)
    notes: str = ""


class ReconciliationOut(BaseModel):
    id: str
    production_entry_id: str
    metric_name: str
    system_value: str
    manual_value: str
    variance: str
    within_tolerance: bool
    validator_role: str
    validator_name: str
    notes: str
    checked_at: datetime


@router.get("/checklist")
def get_pilot_checklist(
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Tenant company context required"
        )
    cset = db.get(CompanySettings, user.effective_company_id)
    return {
        "confirmation_status": cset.confirmation_status_json if cset else {},
        "validators": cset.pilot_validators_json if cset else {},
    }


@router.get("/reconciliations", response_model=list[ReconciliationOut])
def list_reconciliations(
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> list[ReconciliationOut]:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Tenant company context required"
        )
    rows = list(
        db.scalars(
            select(PilotReconciliation)
            .where(PilotReconciliation.company_id == user.effective_company_id)
            .order_by(PilotReconciliation.checked_at.desc())
        )
    )
    return [
        ReconciliationOut(
            id=str(r.id),
            production_entry_id=str(r.production_entry_id),
            metric_name=r.metric_name,
            system_value=str(r.system_value),
            manual_value=str(r.manual_value),
            variance=str(r.variance),
            within_tolerance=r.within_tolerance,
            validator_role=r.validator_role,
            validator_name=r.validator_name,
            notes=r.notes,
            checked_at=r.checked_at,
        )
        for r in rows
    ]


@router.post(
    "/reconciliations", response_model=ReconciliationOut, status_code=status.HTTP_201_CREATED
)
def create_reconciliation(
    payload: ReconciliationCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> ReconciliationOut:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Tenant company context required"
        )
    variance = payload.system_value - payload.manual_value
    within = abs(variance) <= payload.tolerance
    row = PilotReconciliation(
        company_id=user.effective_company_id,
        production_entry_id=uuid.UUID(payload.production_entry_id),
        metric_name=payload.metric_name.strip(),
        system_value=payload.system_value,
        manual_value=payload.manual_value,
        variance=variance,
        within_tolerance=within,
        validator_role=payload.validator_role,
        validator_name=payload.validator_name.strip(),
        notes=payload.notes.strip(),
    )
    db.add(row)
    db.flush()
    write_audit_log(
        db,
        company_id=user.effective_company_id,
        actor=user,
        action="pilot.reconciliation_create",
        entity_type="pilot_reconciliation",
        entity_id=str(row.id),
        after={"metric_name": row.metric_name, "within_tolerance": within},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return ReconciliationOut(
        id=str(row.id),
        production_entry_id=str(row.production_entry_id),
        metric_name=row.metric_name,
        system_value=str(row.system_value),
        manual_value=str(row.manual_value),
        variance=str(row.variance),
        within_tolerance=row.within_tolerance,
        validator_role=row.validator_role,
        validator_name=row.validator_name,
        notes=row.notes,
        checked_at=row.checked_at,
    )
