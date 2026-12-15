"""Costing recalculation & Explain-this-Number detail APIs (Admin / Super Admin only)."""

from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, AuthenticatedUser, require_roles
from ...costing.service import recalculate_period
from ...database import get_db
from ...models.costing import CostingResult

router = APIRouter(prefix="/costing", tags=["costing"])


class RecalculateRequest(BaseModel):
    date_from: date
    date_to: date


class CostingExplainOut(BaseModel):
    """Backs the 'Explain this number' drawer with exact inputs, IDs, units & snapshot."""

    id: str
    production_entry_id: str
    production_date: date
    engine_version: str
    machine_rate_id: str | None
    cycle_standard_id: str | None
    hourly_rate_used: str | None
    standard_cycle_sec: str | None
    actual_cycle_sec: str | None
    cycle_variance_sec: str | None
    cycle_variance_pct: str | None
    standard_cost_per_piece: str | None
    actual_direct_cost_per_piece: str | None
    batch_direct_cost: str | None
    allocated_breakdown_cost: str
    allocated_blockage_cost: str
    allocated_other_cost: str
    allocated_downtime_total: str
    batch_total_cost: str | None
    productive_seconds_used: int | None
    productive_time_source: str
    data_quality: str
    quality_notes: list[str]
    settings_snapshot: dict[str, object]
    is_stale: bool


@router.post("/recalculate")
def trigger_recalculation(
    payload: RecalculateRequest,
    request: Request,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> dict[str, int | str]:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    if payload.date_to < payload.date_from:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="date_to cannot be before date_from",
        )
    summary = recalculate_period(
        db,
        user.effective_company_id,
        date_from=payload.date_from,
        date_to=payload.date_to,
    )
    write_audit_log(
        db,
        company_id=user.effective_company_id,
        actor=user,
        action="costing.recalculate",
        entity_type="costing_results",
        after={
            "date_from": str(payload.date_from),
            "date_to": str(payload.date_to),
            **summary,
        },
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()
    return summary


@router.get("/runs/{production_entry_id}", response_model=CostingExplainOut)
def get_run_costing_explain(
    production_entry_id: str,
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> CostingExplainOut:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    row = db.scalar(
        select(CostingResult).where(
            CostingResult.company_id == user.effective_company_id,
            CostingResult.production_entry_id == uuid.UUID(production_entry_id),
            CostingResult.superseded_at.is_(None),
        )
    )
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Active costing result not found for this run",
        )
    return CostingExplainOut(
        id=str(row.id),
        production_entry_id=str(row.production_entry_id),
        production_date=row.production_date,
        engine_version=row.engine_version,
        machine_rate_id=str(row.machine_rate_id) if row.machine_rate_id else None,
        cycle_standard_id=str(row.cycle_standard_id) if row.cycle_standard_id else None,
        hourly_rate_used=str(row.hourly_rate_used) if row.hourly_rate_used is not None else None,
        standard_cycle_sec=str(row.standard_cycle_sec) if row.standard_cycle_sec is not None else None,
        actual_cycle_sec=str(row.actual_cycle_sec) if row.actual_cycle_sec is not None else None,
        cycle_variance_sec=str(row.cycle_variance_sec) if row.cycle_variance_sec is not None else None,
        cycle_variance_pct=str(row.cycle_variance_pct) if row.cycle_variance_pct is not None else None,
        standard_cost_per_piece=(
            str(row.standard_cost_per_piece) if row.standard_cost_per_piece is not None else None
        ),
        actual_direct_cost_per_piece=(
            str(row.actual_direct_cost_per_piece)
            if row.actual_direct_cost_per_piece is not None
            else None
        ),
        batch_direct_cost=str(row.batch_direct_cost) if row.batch_direct_cost is not None else None,
        allocated_breakdown_cost=str(row.allocated_breakdown_cost),
        allocated_blockage_cost=str(row.allocated_blockage_cost),
        allocated_other_cost=str(row.allocated_other_cost),
        allocated_downtime_total=str(row.allocated_downtime_total),
        batch_total_cost=str(row.batch_total_cost) if row.batch_total_cost is not None else None,
        productive_seconds_used=row.productive_seconds_used,
        productive_time_source=row.productive_time_source,
        data_quality=row.data_quality,
        quality_notes=row.quality_notes_json,
        settings_snapshot=row.settings_snapshot_json,
        is_stale=row.is_stale,
    )
