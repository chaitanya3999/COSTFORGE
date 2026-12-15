"""Company settings (pending-confirmation tracking), shifts, and users API routes."""

from __future__ import annotations

import uuid
from datetime import time

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import (
    ROLE_COMPANY_ADMIN,
    ROLE_SUPER_ADMIN,
    AuthenticatedUser,
    get_current_user,
    require_roles,
)
from ...auth.security import hash_password
from ...database import get_db
from ...models.masters import Shift
from ...models.tenancy import CompanySettings, Role, User

router = APIRouter(tags=["company"])


def _require_tenant_id(user: AuthenticatedUser) -> uuid.UUID:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    return user.effective_company_id


class CompanySettingsOut(BaseModel):
    price_tax_treatment: str
    default_price_uom: str
    productive_time_mode: str
    quality_cost_treatment: str
    rework_treatment: str
    downtime_allocation_method: str
    other_downtime_policy: str
    unallocated_downtime_policy: str
    rounding_mode: str
    currency_decimal_places: int
    unit_cost_decimal_places: int
    qty_reconciliation_mode: str
    import_commit_mode: str
    backdated_recalc_mode: str
    include_material_cost: bool
    include_tooling_cost: bool
    external_llm_enabled: bool
    alert_thresholds_json: dict[str, object]
    pilot_validators_json: dict[str, object]
    confirmation_status_json: dict[str, str]


class CompanySettingsPatch(BaseModel):
    price_tax_treatment: str | None = None
    productive_time_mode: str | None = None
    quality_cost_treatment: str | None = None
    rework_treatment: str | None = None
    downtime_allocation_method: str | None = None
    other_downtime_policy: str | None = None
    rounding_mode: str | None = None
    currency_decimal_places: int | None = Field(default=None, ge=0, le=6)
    unit_cost_decimal_places: int | None = Field(default=None, ge=0, le=6)
    qty_reconciliation_mode: str | None = None
    import_commit_mode: str | None = None
    backdated_recalc_mode: str | None = None
    external_llm_enabled: bool | None = None
    alert_thresholds_json: dict[str, object] | None = None
    pilot_validators_json: dict[str, object] | None = None
    confirmation_status_json: dict[str, str] | None = None


@router.get("/company/settings", response_model=CompanySettingsOut)
def get_company_settings(
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CompanySettingsOut:
    cid = _require_tenant_id(user)
    row = db.get(CompanySettings, cid)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Settings not found")
    return CompanySettingsOut(
        price_tax_treatment=row.price_tax_treatment,
        default_price_uom=row.default_price_uom,
        productive_time_mode=row.productive_time_mode,
        quality_cost_treatment=row.quality_cost_treatment,
        rework_treatment=row.rework_treatment,
        downtime_allocation_method=row.downtime_allocation_method,
        other_downtime_policy=row.other_downtime_policy,
        unallocated_downtime_policy=row.unallocated_downtime_policy,
        rounding_mode=row.rounding_mode,
        currency_decimal_places=row.currency_decimal_places,
        unit_cost_decimal_places=row.unit_cost_decimal_places,
        qty_reconciliation_mode=row.qty_reconciliation_mode,
        import_commit_mode=row.import_commit_mode,
        backdated_recalc_mode=row.backdated_recalc_mode,
        include_material_cost=row.include_material_cost,
        include_tooling_cost=row.include_tooling_cost,
        external_llm_enabled=row.external_llm_enabled,
        alert_thresholds_json=row.alert_thresholds_json,
        pilot_validators_json=row.pilot_validators_json,
        confirmation_status_json=row.confirmation_status_json,
    )


@router.patch("/company/settings", response_model=CompanySettingsOut)
def update_company_settings(
    payload: CompanySettingsPatch,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CompanySettingsOut:
    cid = _require_tenant_id(user)
    row = db.get(CompanySettings, cid)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Settings not found")

    updates = payload.model_dump(exclude_none=True)
    before = {k: getattr(row, k) for k in updates}
    for key, val in updates.items():
        setattr(row, key, val)

    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="company_settings.update",
        entity_type="company_settings",
        entity_id=str(cid),
        before=before,
        after=updates,
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return get_company_settings(user=user, db=db)


# ── Shifts ────────────────────────────────────────────────────────────────
class ShiftOut(BaseModel):
    id: str
    code: str
    name: str
    start_time: time
    end_time: time
    break_minutes: int
    nominal_minutes: int
    is_active: bool


class ShiftCreate(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=120)
    start_time: time
    end_time: time
    break_minutes: int = Field(default=30, ge=0)
    nominal_minutes: int = Field(default=480, gt=0)


@router.get("/shifts", response_model=list[ShiftOut])
def list_shifts(
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ShiftOut]:
    cid = _require_tenant_id(user)
    rows = list(
        db.scalars(
            select(Shift)
            .where(Shift.company_id == cid, Shift.deleted_at.is_(None))
            .order_by(Shift.code)
        )
    )
    return [
        ShiftOut(
            id=str(s.id),
            code=s.code,
            name=s.name,
            start_time=s.start_time,
            end_time=s.end_time,
            break_minutes=s.break_minutes,
            nominal_minutes=s.nominal_minutes,
            is_active=s.is_active,
        )
        for s in rows
    ]


@router.post("/shifts", response_model=ShiftOut, status_code=status.HTTP_201_CREATED)
def create_shift(
    payload: ShiftCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> ShiftOut:
    cid = _require_tenant_id(user)
    s = Shift(
        company_id=cid,
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        start_time=payload.start_time,
        end_time=payload.end_time,
        break_minutes=payload.break_minutes,
        nominal_minutes=payload.nominal_minutes,
    )
    db.add(s)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Shift code '{s.code}' already exists",
        ) from exc
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="shift.create",
        entity_type="shift",
        entity_id=str(s.id),
        after={"code": s.code, "name": s.name},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return ShiftOut(
        id=str(s.id),
        code=s.code,
        name=s.name,
        start_time=s.start_time,
        end_time=s.end_time,
        break_minutes=s.break_minutes,
        nominal_minutes=s.nominal_minutes,
        is_active=s.is_active,
    )


# ── Users Directory ───────────────────────────────────────────────────────
class UserOut(BaseModel):
    id: str
    email: str
    name: str
    role: str
    is_active: bool


class UserCreate(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    name: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=10, max_length=255)
    role_code: str = Field(pattern="^(company_admin|production_user)$")


@router.get("/users", response_model=list[UserOut])
def list_users(
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> list[UserOut]:
    cid = _require_tenant_id(user)
    rows = list(
        db.scalars(
            select(User)
            .where(User.company_id == cid, User.deleted_at.is_(None))
            .order_by(User.email)
        )
    )
    return [
        UserOut(id=str(u.id), email=u.email, name=u.name, role=u.role.code, is_active=u.is_active)
        for u in rows
    ]


@router.post("/users", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def create_user(
    payload: UserCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> UserOut:
    cid = _require_tenant_id(user)
    role = db.scalar(select(Role).where(Role.code == payload.role_code))
    if role is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role code")
    new_user = User(
        company_id=cid,
        email=payload.email.strip().lower(),
        name=payload.name.strip(),
        password_hash=hash_password(payload.password),
        role_id=role.id,
        is_active=True,
    )
    db.add(new_user)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Email address is already registered",
        ) from exc
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="user.create",
        entity_type="user",
        entity_id=str(new_user.id),
        after={"email": new_user.email, "role": role.code},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return UserOut(
        id=str(new_user.id),
        email=new_user.email,
        name=new_user.name,
        role=role.code,
        is_active=new_user.is_active,
    )
