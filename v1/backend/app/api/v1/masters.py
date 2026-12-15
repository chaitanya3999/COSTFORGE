"""Master data API routes (tenant-isolated, RBAC-enforced, soft-delete, audited).

Strict production_user redaction:
- GET /customer-prices and /machines/{id}/rates return HTTP 403 for production_user.
- GET /machines never leaks hourly_rate fields.
- All monetary/rate inputs use Decimal (never float).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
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
from ...database import get_db
from ...models.masters import (
    Customer,
    CustomerPrice,
    CycleTimeStandard,
    EligibleMachine,
    Machine,
    MachineRate,
    Part,
    RoutingOperation,
    WorkCentre,
)
from .pagination import PaginatedResponse, build_paginated

router = APIRouter(tags=["masters"])


def _require_tenant_id(user: AuthenticatedUser) -> uuid.UUID:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required (set X-Company-Id for Super Admin)",
        )
    return user.effective_company_id


def _handle_integrity_error(exc: IntegrityError, detail: str) -> None:
    raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail) from exc


# ── Work Centres ──────────────────────────────────────────────────────────
class WorkCentreCreate(BaseModel):
    code: str = Field(min_length=1, max_length=32)
    name: str = Field(min_length=1, max_length=120)


class WorkCentreOut(BaseModel):
    id: str
    code: str
    name: str
    is_active: bool


@router.get("/work-centres", response_model=list[WorkCentreOut])
def list_work_centres(
    include_inactive: bool = False,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[WorkCentreOut]:
    cid = _require_tenant_id(user)
    stmt = select(WorkCentre).where(WorkCentre.company_id == cid)
    if not include_inactive:
        stmt = stmt.where(WorkCentre.is_active.is_(True), WorkCentre.deleted_at.is_(None))
    rows = list(db.scalars(stmt.order_by(WorkCentre.code)))
    return [WorkCentreOut(id=str(r.id), code=r.code, name=r.name, is_active=r.is_active) for r in rows]


@router.post("/work-centres", response_model=WorkCentreOut, status_code=status.HTTP_201_CREATED)
def create_work_centre(
    payload: WorkCentreCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> WorkCentreOut:
    cid = _require_tenant_id(user)
    wc = WorkCentre(company_id=cid, code=payload.code.strip().upper(), name=payload.name.strip())
    db.add(wc)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(exc, f"Work centre code '{wc.code}' already exists")
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="work_centre.create",
        entity_type="work_centre",
        entity_id=str(wc.id),
        after={"code": wc.code, "name": wc.name},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return WorkCentreOut(id=str(wc.id), code=wc.code, name=wc.name, is_active=wc.is_active)


# ── Machines & Effective-Dated Rates ──────────────────────────────────────
class MachineCreate(BaseModel):
    work_centre_id: str
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    status: str = Field(default="active", pattern="^(active|inactive|maintenance)$")
    active_from: date = Field(default_factory=date.today)


class MachineOut(BaseModel):
    id: str
    work_centre_id: str
    code: str
    name: str
    status: str
    active_from: date
    active_to: date | None
    is_active: bool


class MachineRateCreate(BaseModel):
    hourly_rate: Decimal = Field(gt=Decimal("0"))
    effective_from: date
    effective_to: date | None = None
    includes_downtime_allowance: bool = False
    rate_inclusions_note: str = ""


class MachineRateOut(BaseModel):
    id: str
    machine_id: str
    hourly_rate: str
    effective_from: date
    effective_to: date | None
    includes_downtime_allowance: bool
    rate_inclusions_note: str


@router.get("/machines", response_model=PaginatedResponse[MachineOut])
def list_machines(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    search: str | None = Query(default=None),
    work_centre_id: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PaginatedResponse[MachineOut]:
    cid = _require_tenant_id(user)
    stmt = select(Machine).where(Machine.company_id == cid, Machine.deleted_at.is_(None))
    count_stmt = select(func.count()).select_from(Machine).where(
        Machine.company_id == cid, Machine.deleted_at.is_(None)
    )
    if work_centre_id:
        wc_uuid = uuid.UUID(work_centre_id)
        stmt = stmt.where(Machine.work_centre_id == wc_uuid)
        count_stmt = count_stmt.where(Machine.work_centre_id == wc_uuid)
    if search:
        pattern = f"%{search.strip()}%"
        cond = Machine.code.ilike(pattern) | Machine.name.ilike(pattern)
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)

    total = int(db.scalar(count_stmt) or 0)
    rows = list(db.scalars(stmt.order_by(Machine.code).offset((page - 1) * page_size).limit(page_size)))
    return build_paginated(
        [
            MachineOut(
                id=str(m.id),
                work_centre_id=str(m.work_centre_id),
                code=m.code,
                name=m.name,
                status=m.status,
                active_from=m.active_from,
                active_to=m.active_to,
                is_active=m.is_active,
            )
            for m in rows
        ],
        total,
        page,
        page_size,
    )


@router.post("/machines", response_model=MachineOut, status_code=status.HTTP_201_CREATED)
def create_machine(
    payload: MachineCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> MachineOut:
    cid = _require_tenant_id(user)
    m = Machine(
        company_id=cid,
        work_centre_id=uuid.UUID(payload.work_centre_id),
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        status=payload.status,
        active_from=payload.active_from,
    )
    db.add(m)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(exc, f"Machine code '{m.code}' already exists or invalid work centre")
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="machine.create",
        entity_type="machine",
        entity_id=str(m.id),
        after={"code": m.code, "name": m.name, "status": m.status},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return MachineOut(
        id=str(m.id),
        work_centre_id=str(m.work_centre_id),
        code=m.code,
        name=m.name,
        status=m.status,
        active_from=m.active_from,
        active_to=m.active_to,
        is_active=m.is_active,
    )


@router.delete("/machines/{machine_id}", status_code=status.HTTP_204_NO_CONTENT)
def soft_delete_machine(
    machine_id: str,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> None:
    """Soft-delete only for referenced masters (never hard-delete)."""
    cid = _require_tenant_id(user)
    m = db.scalar(
        select(Machine).where(Machine.company_id == cid, Machine.id == uuid.UUID(machine_id))
    )
    if m is None or m.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Machine not found")
    m.is_active = False
    m.status = "inactive"
    m.deleted_at = datetime.now(timezone.utc)
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="machine.soft_delete",
        entity_type="machine",
        entity_id=str(m.id),
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()


@router.get("/machines/{machine_id}/rates", response_model=list[MachineRateOut])
def list_machine_rates(
    machine_id: str,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> list[MachineRateOut]:
    """Rate history is restricted from production_user (HTTP 403)."""
    cid = _require_tenant_id(user)
    rows = list(
        db.scalars(
            select(MachineRate)
            .where(MachineRate.company_id == cid, MachineRate.machine_id == uuid.UUID(machine_id))
            .order_by(MachineRate.effective_from.desc())
        )
    )
    return [
        MachineRateOut(
            id=str(r.id),
            machine_id=str(r.machine_id),
            hourly_rate=str(r.hourly_rate),
            effective_from=r.effective_from,
            effective_to=r.effective_to,
            includes_downtime_allowance=r.includes_downtime_allowance,
            rate_inclusions_note=r.rate_inclusions_note,
        )
        for r in rows
    ]


@router.post(
    "/machines/{machine_id}/rates",
    response_model=MachineRateOut,
    status_code=status.HTTP_201_CREATED,
)
def create_machine_rate(
    machine_id: str,
    payload: MachineRateCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> MachineRateOut:
    cid = _require_tenant_id(user)
    if payload.effective_to is not None and payload.effective_to < payload.effective_from:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="effective_to cannot be before effective_from",
        )
    rate = MachineRate(
        company_id=cid,
        machine_id=uuid.UUID(machine_id),
        hourly_rate=payload.hourly_rate,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        includes_downtime_allowance=payload.includes_downtime_allowance,
        rate_inclusions_note=payload.rate_inclusions_note,
        created_by=user.id,
    )
    db.add(rate)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(
            exc, "Overlapping effective date range for this machine rate or invalid machine ID"
        )
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="machine_rate.create",
        entity_type="machine_rate",
        entity_id=str(rate.id),
        after={
            "machine_id": str(rate.machine_id),
            "hourly_rate": str(rate.hourly_rate),
            "effective_from": str(rate.effective_from),
            "includes_downtime_allowance": rate.includes_downtime_allowance,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return MachineRateOut(
        id=str(rate.id),
        machine_id=str(rate.machine_id),
        hourly_rate=str(rate.hourly_rate),
        effective_from=rate.effective_from,
        effective_to=rate.effective_to,
        includes_downtime_allowance=rate.includes_downtime_allowance,
        rate_inclusions_note=rate.rate_inclusions_note,
    )


# ── Customers & Customer Prices (Prices strictly 403 for production_user) ─
class CustomerCreate(BaseModel):
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    contact_email: str | None = None


class CustomerOut(BaseModel):
    id: str
    code: str
    name: str
    contact_email: str | None
    is_active: bool


class CustomerPriceCreate(BaseModel):
    customer_id: str
    part_id: str
    selling_price: Decimal = Field(gt=Decimal("0"))
    unit_of_measure: str = "pcs"
    tax_treatment: str = Field(default="exclusive_of_gst", pattern="^(exclusive_of_gst|inclusive_of_gst)$")
    gst_rate_pct: Decimal = Field(default=Decimal("0"), ge=Decimal("0"), le=Decimal("100"))
    effective_from: date
    effective_to: date | None = None
    notes: str = ""


class CustomerPriceOut(BaseModel):
    id: str
    customer_id: str
    part_id: str
    selling_price: str
    unit_of_measure: str
    tax_treatment: str
    gst_rate_pct: str
    effective_from: date
    effective_to: date | None
    notes: str


@router.get("/customers", response_model=PaginatedResponse[CustomerOut])
def list_customers(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    search: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> PaginatedResponse[CustomerOut]:
    cid = _require_tenant_id(user)
    stmt = select(Customer).where(Customer.company_id == cid, Customer.deleted_at.is_(None))
    count_stmt = select(func.count()).select_from(Customer).where(
        Customer.company_id == cid, Customer.deleted_at.is_(None)
    )
    if search:
        pattern = f"%{search.strip()}%"
        cond = Customer.code.ilike(pattern) | Customer.name.ilike(pattern)
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)
    total = int(db.scalar(count_stmt) or 0)
    rows = list(db.scalars(stmt.order_by(Customer.code).offset((page - 1) * page_size).limit(page_size)))
    return build_paginated(
        [
            CustomerOut(
                id=str(c.id),
                code=c.code,
                name=c.name,
                contact_email=c.contact_email,
                is_active=c.is_active,
            )
            for c in rows
        ],
        total,
        page,
        page_size,
    )


@router.post("/customers", response_model=CustomerOut, status_code=status.HTTP_201_CREATED)
def create_customer(
    payload: CustomerCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CustomerOut:
    cid = _require_tenant_id(user)
    c = Customer(
        company_id=cid,
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        contact_email=payload.contact_email,
    )
    db.add(c)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(exc, f"Customer code '{c.code}' already exists")
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="customer.create",
        entity_type="customer",
        entity_id=str(c.id),
        after={"code": c.code, "name": c.name},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return CustomerOut(
        id=str(c.id), code=c.code, name=c.name, contact_email=c.contact_email, is_active=c.is_active
    )


@router.get("/customer-prices", response_model=list[CustomerPriceOut])
def list_customer_prices(
    part_id: str | None = None,
    customer_id: str | None = None,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> list[CustomerPriceOut]:
    cid = _require_tenant_id(user)
    stmt = select(CustomerPrice).where(CustomerPrice.company_id == cid)
    if part_id:
        stmt = stmt.where(CustomerPrice.part_id == uuid.UUID(part_id))
    if customer_id:
        stmt = stmt.where(CustomerPrice.customer_id == uuid.UUID(customer_id))
    rows = list(db.scalars(stmt.order_by(CustomerPrice.effective_from.desc())))
    return [
        CustomerPriceOut(
            id=str(p.id),
            customer_id=str(p.customer_id),
            part_id=str(p.part_id),
            selling_price=str(p.selling_price),
            unit_of_measure=p.unit_of_measure,
            tax_treatment=p.tax_treatment,
            gst_rate_pct=str(p.gst_rate_pct),
            effective_from=p.effective_from,
            effective_to=p.effective_to,
            notes=p.notes,
        )
        for p in rows
    ]


@router.post("/customer-prices", response_model=CustomerPriceOut, status_code=status.HTTP_201_CREATED)
def create_customer_price(
    payload: CustomerPriceCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CustomerPriceOut:
    cid = _require_tenant_id(user)
    cp = CustomerPrice(
        company_id=cid,
        customer_id=uuid.UUID(payload.customer_id),
        part_id=uuid.UUID(payload.part_id),
        selling_price=payload.selling_price,
        unit_of_measure=payload.unit_of_measure,
        tax_treatment=payload.tax_treatment,
        gst_rate_pct=payload.gst_rate_pct,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        notes=payload.notes,
        created_by=user.id,
    )
    db.add(cp)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(
            exc, "Overlapping effective date range for this customer/part price"
        )
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="customer_price.create",
        entity_type="customer_price",
        entity_id=str(cp.id),
        after={
            "part_id": str(cp.part_id),
            "customer_id": str(cp.customer_id),
            "selling_price": str(cp.selling_price),
            "effective_from": str(cp.effective_from),
        },
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return CustomerPriceOut(
        id=str(cp.id),
        customer_id=str(cp.customer_id),
        part_id=str(cp.part_id),
        selling_price=str(cp.selling_price),
        unit_of_measure=cp.unit_of_measure,
        tax_treatment=cp.tax_treatment,
        gst_rate_pct=str(cp.gst_rate_pct),
        effective_from=cp.effective_from,
        effective_to=cp.effective_to,
        notes=cp.notes,
    )


# ── Parts, Versioned Routings, Eligible Machines & Cycle Standards ────────
class PartCreate(BaseModel):
    customer_id: str
    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    unit_of_measure: str = "pcs"


class PartOut(BaseModel):
    id: str
    customer_id: str
    code: str
    name: str
    unit_of_measure: str
    is_active: bool


class RoutingOpCreate(BaseModel):
    work_centre_id: str
    sequence: int = Field(ge=1)
    setup_code: str = Field(min_length=1, max_length=64)
    setup_name: str = Field(min_length=1, max_length=255)
    revision: int = Field(default=1, ge=1)
    effective_from: date = Field(default_factory=date.today)
    effective_to: date | None = None


class RoutingOpOut(BaseModel):
    id: str
    part_id: str
    work_centre_id: str
    sequence: int
    setup_code: str
    setup_name: str
    revision: int
    effective_from: date
    effective_to: date | None
    is_active: bool


class EligibleMachinesUpdate(BaseModel):
    machine_ids: list[str]
    preferred_machine_id: str | None = None


class CycleStandardCreate(BaseModel):
    machine_id: str | None = None
    standard_cycle_seconds: int = Field(gt=0)
    revision: int = Field(default=1, ge=1)
    effective_from: date = Field(default_factory=date.today)
    effective_to: date | None = None
    reason: str = ""


class CycleStandardOut(BaseModel):
    id: str
    routing_operation_id: str
    machine_id: str | None
    standard_cycle_seconds: int
    revision: int
    effective_from: date
    effective_to: date | None
    reason: str


@router.get("/parts", response_model=PaginatedResponse[PartOut])
def list_parts(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=200),
    search: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PaginatedResponse[PartOut]:
    cid = _require_tenant_id(user)
    stmt = select(Part).where(Part.company_id == cid, Part.deleted_at.is_(None))
    count_stmt = select(func.count()).select_from(Part).where(
        Part.company_id == cid, Part.deleted_at.is_(None)
    )
    if search:
        pattern = f"%{search.strip()}%"
        cond = Part.code.ilike(pattern) | Part.name.ilike(pattern)
        stmt = stmt.where(cond)
        count_stmt = count_stmt.where(cond)
    total = int(db.scalar(count_stmt) or 0)
    rows = list(db.scalars(stmt.order_by(Part.code).offset((page - 1) * page_size).limit(page_size)))
    return build_paginated(
        [
            PartOut(
                id=str(p.id),
                customer_id=str(p.customer_id),
                code=p.code,
                name=p.name,
                unit_of_measure=p.unit_of_measure,
                is_active=p.is_active,
            )
            for p in rows
        ],
        total,
        page,
        page_size,
    )


@router.post("/parts", response_model=PartOut, status_code=status.HTTP_201_CREATED)
def create_part(
    payload: PartCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> PartOut:
    cid = _require_tenant_id(user)
    p = Part(
        company_id=cid,
        customer_id=uuid.UUID(payload.customer_id),
        code=payload.code.strip().upper(),
        name=payload.name.strip(),
        unit_of_measure=payload.unit_of_measure,
    )
    db.add(p)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(exc, f"Part code '{p.code}' already exists or invalid customer")
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="part.create",
        entity_type="part",
        entity_id=str(p.id),
        after={"code": p.code, "name": p.name},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return PartOut(
        id=str(p.id),
        customer_id=str(p.customer_id),
        code=p.code,
        name=p.name,
        unit_of_measure=p.unit_of_measure,
        is_active=p.is_active,
    )


@router.get("/parts/{part_id}/routings", response_model=list[RoutingOpOut])
def list_part_routings(
    part_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[RoutingOpOut]:
    cid = _require_tenant_id(user)
    rows = list(
        db.scalars(
            select(RoutingOperation)
            .where(
                RoutingOperation.company_id == cid,
                RoutingOperation.part_id == uuid.UUID(part_id),
                RoutingOperation.deleted_at.is_(None),
            )
            .order_by(RoutingOperation.sequence, RoutingOperation.effective_from.desc())
        )
    )
    return [
        RoutingOpOut(
            id=str(r.id),
            part_id=str(r.part_id),
            work_centre_id=str(r.work_centre_id),
            sequence=r.sequence,
            setup_code=r.setup_code,
            setup_name=r.setup_name,
            revision=r.revision,
            effective_from=r.effective_from,
            effective_to=r.effective_to,
            is_active=r.is_active,
        )
        for r in rows
    ]


@router.post(
    "/parts/{part_id}/routings", response_model=RoutingOpOut, status_code=status.HTTP_201_CREATED
)
def create_part_routing(
    part_id: str,
    payload: RoutingOpCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> RoutingOpOut:
    cid = _require_tenant_id(user)
    op = RoutingOperation(
        company_id=cid,
        part_id=uuid.UUID(part_id),
        work_centre_id=uuid.UUID(payload.work_centre_id),
        sequence=payload.sequence,
        setup_code=payload.setup_code.strip().upper(),
        setup_name=payload.setup_name.strip(),
        revision=payload.revision,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
    )
    db.add(op)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(exc, "Overlapping routing effective date range for this setup")
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="routing_operation.create",
        entity_type="routing_operation",
        entity_id=str(op.id),
        after={"setup_code": op.setup_code, "sequence": op.sequence, "revision": op.revision},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return RoutingOpOut(
        id=str(op.id),
        part_id=str(op.part_id),
        work_centre_id=str(op.work_centre_id),
        sequence=op.sequence,
        setup_code=op.setup_code,
        setup_name=op.setup_name,
        revision=op.revision,
        effective_from=op.effective_from,
        effective_to=op.effective_to,
        is_active=op.is_active,
    )


@router.put("/routings/{routing_id}/eligible-machines", status_code=status.HTTP_200_OK)
def set_eligible_machines(
    routing_id: str,
    payload: EligibleMachinesUpdate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    cid = _require_tenant_id(user)
    op_uuid = uuid.UUID(routing_id)
    existing = list(
        db.scalars(
            select(EligibleMachine).where(
                EligibleMachine.company_id == cid,
                EligibleMachine.routing_operation_id == op_uuid,
            )
        )
    )
    for row in existing:
        db.delete(row)
    db.flush()
    for m_id in dict.fromkeys(payload.machine_ids):
        db.add(
            EligibleMachine(
                company_id=cid,
                routing_operation_id=op_uuid,
                machine_id=uuid.UUID(m_id),
                is_preferred=(m_id == payload.preferred_machine_id),
            )
        )
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="eligible_machines.update",
        entity_type="routing_operation",
        entity_id=routing_id,
        after={"machine_ids": payload.machine_ids},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return {"routing_operation_id": routing_id, "count": len(set(payload.machine_ids))}


@router.get("/routings/{routing_id}/cycle-standards", response_model=list[CycleStandardOut])
def list_cycle_standards(
    routing_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[CycleStandardOut]:
    cid = _require_tenant_id(user)
    rows = list(
        db.scalars(
            select(CycleTimeStandard)
            .where(
                CycleTimeStandard.company_id == cid,
                CycleTimeStandard.routing_operation_id == uuid.UUID(routing_id),
            )
            .order_by(CycleTimeStandard.revision.desc(), CycleTimeStandard.effective_from.desc())
        )
    )
    return [
        CycleStandardOut(
            id=str(s.id),
            routing_operation_id=str(s.routing_operation_id),
            machine_id=str(s.machine_id) if s.machine_id else None,
            standard_cycle_seconds=s.standard_cycle_seconds,
            revision=s.revision,
            effective_from=s.effective_from,
            effective_to=s.effective_to,
            reason=s.reason,
        )
        for s in rows
    ]


@router.post(
    "/routings/{routing_id}/cycle-standards",
    response_model=CycleStandardOut,
    status_code=status.HTTP_201_CREATED,
)
def create_cycle_standard(
    routing_id: str,
    payload: CycleStandardCreate,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CycleStandardOut:
    cid = _require_tenant_id(user)
    std = CycleTimeStandard(
        company_id=cid,
        routing_operation_id=uuid.UUID(routing_id),
        machine_id=uuid.UUID(payload.machine_id) if payload.machine_id else None,
        standard_cycle_seconds=payload.standard_cycle_seconds,
        revision=payload.revision,
        effective_from=payload.effective_from,
        effective_to=payload.effective_to,
        reason=payload.reason,
        created_by=user.id,
    )
    db.add(std)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        _handle_integrity_error(
            exc, "Overlapping effective date range for this cycle-time standard"
        )
    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="cycle_standard.create",
        entity_type="cycle_time_standard",
        entity_id=str(std.id),
        after={
            "routing_operation_id": routing_id,
            "standard_cycle_seconds": std.standard_cycle_seconds,
            "machine_id": payload.machine_id,
            "revision": std.revision,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return CycleStandardOut(
        id=str(std.id),
        routing_operation_id=str(std.routing_operation_id),
        machine_id=str(std.machine_id) if std.machine_id else None,
        standard_cycle_seconds=std.standard_cycle_seconds,
        revision=std.revision,
        effective_from=std.effective_from,
        effective_to=std.effective_to,
        reason=std.reason,
    )
