"""Dashboards A & B, Machine/Part/Customer/Shift analytics (MQ1-MQ4) & audited CSV exports.

All profitability endpoints strictly require company_admin or owner_super_admin (403 for production_user).
Revenue, profit/(loss), and machine-cost margin are computed strictly at part level
via aggregate_part_profitability() — never double-counted per production_entry.
"""

from __future__ import annotations

import csv
import io
import uuid
from collections import defaultdict
from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...audit.service import write_audit_log
from ...auth.rbac import ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, AuthenticatedUser, require_roles
from ...costing.engine import aggregate_part_profitability, normalize_price_excl_gst
from ...costing.rounding import ZERO, quantize_currency
from ...costing.service import load_costing_settings
from ...costing.types import (
    DataQuality,
    PriceTaxTreatment,
    ProductiveTimeSource,
    RoutingOperationInput,
    RunCostingResult,
    RunInput,
)
from ...database import get_db
from ...imports.templates import sanitize_csv_cell
from ...models.costing import CostingResult, UnallocatedDowntimeLossRow
from ...models.imports import ProductionEntry
from ...models.masters import CustomerPrice, Machine, Part, RoutingOperation

router = APIRouter(tags=["dashboards"])


class DashboardKPIs(BaseModel):
    production_quantity: int
    customer_revenue: str
    manufacturing_cost: str
    profit_loss: str
    machine_cost_margin_pct: str | None
    productive_machine_cost: str
    allocated_breakdown_cost: str
    allocated_blockage_cost: str
    allocated_other_cost: str
    unallocated_downtime_cost: str
    data_quality_counts: dict[str, int]


class CycleComparisonBar(BaseModel):
    setup_code: str
    part_code: str
    standard_cycle_sec: str
    actual_cycle_sec: str
    variance_pct: str | None


class DashboardResponse(BaseModel):
    view: str  # "A_DIRECT" | "B_DOWNTIME_ALLOCATED"
    date_from: date
    date_to: date
    kpis: DashboardKPIs
    cycle_bars: list[CycleComparisonBar]
    stale_count: int


def _require_tenant_id(user: AuthenticatedUser) -> uuid.UUID:
    if user.effective_company_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tenant company context required",
        )
    return user.effective_company_id


def _load_filtered_data(
    db: Session,
    company_id: uuid.UUID,
    *,
    date_from: date,
    date_to: date,
    machine_id: str | None = None,
    shift_id: str | None = None,
    part_id: str | None = None,
):
    c_stmt = select(CostingResult).where(
        CostingResult.company_id == company_id,
        CostingResult.superseded_at.is_(None),
        CostingResult.production_date >= date_from,
        CostingResult.production_date <= date_to,
    )
    if machine_id:
        c_stmt = c_stmt.where(CostingResult.machine_id == uuid.UUID(machine_id))
    if shift_id:
        c_stmt = c_stmt.where(CostingResult.shift_id == uuid.UUID(shift_id))
    if part_id:
        c_stmt = c_stmt.where(CostingResult.part_id == uuid.UUID(part_id))

    cost_rows = list(db.scalars(c_stmt))
    entry_ids = [r.production_entry_id for r in cost_rows]
    entries = (
        list(
            db.scalars(
                select(ProductionEntry).where(
                    ProductionEntry.company_id == company_id,
                    ProductionEntry.id.in_(entry_ids),
                    ProductionEntry.voided_at.is_(None),
                )
            )
        )
        if entry_ids
        else []
    )
    unalloc_rows = list(
        db.scalars(
            select(UnallocatedDowntimeLossRow).where(
                UnallocatedDowntimeLossRow.company_id == company_id,
                UnallocatedDowntimeLossRow.superseded_at.is_(None),
                UnallocatedDowntimeLossRow.production_date >= date_from,
                UnallocatedDowntimeLossRow.production_date <= date_to,
            )
        )
    )
    return cost_rows, entries, unalloc_rows


def _build_dashboard(
    view: str,
    db: Session,
    company_id: uuid.UUID,
    *,
    date_from: date,
    date_to: date,
    machine_id: str | None,
    shift_id: str | None,
    part_id: str | None,
) -> DashboardResponse:
    cfg = load_costing_settings(db, company_id)
    cost_rows, entries, unalloc_rows = _load_filtered_data(
        db,
        company_id,
        date_from=date_from,
        date_to=date_to,
        machine_id=machine_id,
        shift_id=shift_id,
        part_id=part_id,
    )
    include_dt = view == "B_DOWNTIME_ALLOCATED"

    parts = {
        p.id: p
        for p in db.scalars(select(Part).where(Part.company_id == company_id))
    }
    routings = list(
        db.scalars(
            select(RoutingOperation).where(
                RoutingOperation.company_id == company_id,
                RoutingOperation.deleted_at.is_(None),
            )
        )
    )
    routing_by_id = {r.id: r for r in routings}
    prices = list(
        db.scalars(select(CustomerPrice).where(CustomerPrice.company_id == company_id))
    )

    run_inputs = [
        RunInput(
            entry_id=str(e.id),
            production_date=e.production_date,
            shift_id=str(e.shift_id),
            machine_id=str(e.machine_id),
            part_id=str(e.part_id),
            routing_operation_id=str(e.routing_operation_id),
            elapsed_seconds=e.elapsed_seconds,
            productive_seconds=e.productive_seconds,
            total_produced_qty=e.total_produced_qty,
            accepted_qty=e.accepted_qty,
            rejected_qty=e.rejected_qty,
            rework_qty=e.rework_qty,
            scrap_value=e.scrap_value,
        )
        for e in entries
    ]
    res_objs = [
        RunCostingResult(
            entry_id=str(c.production_entry_id),
            production_date=c.production_date,
            shift_id=str(c.shift_id),
            machine_id=str(c.machine_id),
            part_id=str(c.part_id),
            routing_operation_id=str(c.routing_operation_id),
            engine_version=c.engine_version,
            machine_rate_id=str(c.machine_rate_id) if c.machine_rate_id else None,
            cycle_standard_id=str(c.cycle_standard_id) if c.cycle_standard_id else None,
            hourly_rate_used=c.hourly_rate_used,
            standard_cycle_sec=c.standard_cycle_sec,
            actual_cycle_sec=c.actual_cycle_sec,
            cycle_variance_sec=c.cycle_variance_sec,
            cycle_variance_pct=c.cycle_variance_pct,
            standard_cost_per_piece=c.standard_cost_per_piece,
            actual_direct_cost_per_piece=c.actual_direct_cost_per_piece,
            batch_direct_cost=c.batch_direct_cost,
            rework_pool_cost=c.rework_pool_cost,
            scrap_value=c.scrap_value,
            productive_seconds_used=c.productive_seconds_used,
            productive_time_source=ProductiveTimeSource(c.productive_time_source),
            allocated_breakdown_cost=c.allocated_breakdown_cost,
            allocated_blockage_cost=c.allocated_blockage_cost,
            allocated_other_cost=c.allocated_other_cost,
            allocated_downtime_total=c.allocated_downtime_total,
            batch_total_cost=c.batch_total_cost,
            data_quality=DataQuality(c.data_quality),
            quality_notes=tuple(c.quality_notes_json),
            settings_snapshot=c.settings_snapshot_json,
        )
        for c in cost_rows
    ]

    op_inputs = [
        RoutingOperationInput(id=str(r.id), part_id=str(r.part_id), sequence=r.sequence, setup_code=r.setup_code)
        for r in routings
    ]

    # Part-level rollup to guarantee zero double-counted revenue
    total_qty = 0
    total_rev = ZERO
    total_mfg = ZERO
    distinct_part_ids = {r.part_id for r in cost_rows}
    for pid in distinct_part_ids:
        part_price_rows = [
            cp
            for cp in prices
            if cp.part_id == pid
            and cp.effective_from <= date_to
            and (cp.effective_to is None or cp.effective_to >= date_from)
        ]
        part_price_rows.sort(key=lambda x: x.effective_from, reverse=True)
        selling_excl: Decimal | None = None
        if part_price_rows:
            cp = part_price_rows[0]
            selling_excl = normalize_price_excl_gst(
                cp.selling_price, PriceTaxTreatment(cp.tax_treatment), cp.gst_rate_pct
            )
        summary = aggregate_part_profitability(
            str(pid), op_inputs, run_inputs, res_objs, selling_excl, cfg
        )
        total_qty += summary.final_accepted_qty
        if summary.revenue is not None:
            total_rev += summary.revenue
        total_mfg += (
            summary.total_batch_cost_with_downtime if include_dt else summary.total_batch_cost_direct
        )

    sum_direct = sum((c.batch_direct_cost for c in cost_rows if c.batch_direct_cost is not None), ZERO)
    sum_bkdn = sum((c.allocated_breakdown_cost for c in cost_rows), ZERO) if include_dt else ZERO
    sum_blk = sum((c.allocated_blockage_cost for c in cost_rows), ZERO) if include_dt else ZERO
    sum_oth = sum((c.allocated_other_cost for c in cost_rows), ZERO) if include_dt else ZERO
    sum_unalloc = sum((u.total_unallocated_cost for u in unalloc_rows), ZERO)
    profit = total_rev - total_mfg
    margin_pct = (
        str(quantize_currency((profit / total_rev) * Decimal("100"), rounding_mode=cfg.rounding_mode))
        if total_rev > ZERO
        else None
    )

    dq_counts: dict[str, int] = defaultdict(int)
    for c in cost_rows:
        dq_counts[c.data_quality] += 1

    cycle_bars: list[CycleComparisonBar] = []
    for c in cost_rows[:12]:
        if c.standard_cycle_sec is None or c.actual_cycle_sec is None:
            continue
        ro = routing_by_id.get(c.routing_operation_id)
        pt = parts.get(c.part_id)
        cycle_bars.append(
            CycleComparisonBar(
                setup_code=ro.setup_code if ro else "SETUP",
                part_code=pt.code if pt else "PART",
                standard_cycle_sec=str(quantize_currency(c.standard_cycle_sec)),
                actual_cycle_sec=str(quantize_currency(c.actual_cycle_sec)),
                variance_pct=(
                    str(quantize_currency(c.cycle_variance_pct))
                    if c.cycle_variance_pct is not None
                    else None
                ),
            )
        )

    rc = lambda v: str(
        quantize_currency(v, decimal_places=cfg.currency_decimal_places, rounding_mode=cfg.rounding_mode)
    )
    return DashboardResponse(
        view=view,
        date_from=date_from,
        date_to=date_to,
        kpis=DashboardKPIs(
            production_quantity=total_qty,
            customer_revenue=rc(total_rev),
            manufacturing_cost=rc(total_mfg),
            profit_loss=rc(profit),
            machine_cost_margin_pct=margin_pct,
            productive_machine_cost=rc(sum_direct),
            allocated_breakdown_cost=rc(sum_bkdn),
            allocated_blockage_cost=rc(sum_blk),
            allocated_other_cost=rc(sum_oth),
            unallocated_downtime_cost=rc(sum_unalloc),
            data_quality_counts=dict(dq_counts),
        ),
        cycle_bars=cycle_bars,
        stale_count=sum(1 for c in cost_rows if c.is_stale),
    )


@router.get("/dashboards/a", response_model=DashboardResponse)
def get_dashboard_a(
    date_from: date = Query(...),
    date_to: date = Query(...),
    machine_id: str | None = Query(default=None),
    shift_id: str | None = Query(default=None),
    part_id: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> DashboardResponse:
    """Dashboard A — Direct Cost (without downtime allocation)."""
    cid = _require_tenant_id(user)
    return _build_dashboard(
        "A_DIRECT",
        db,
        cid,
        date_from=date_from,
        date_to=date_to,
        machine_id=machine_id,
        shift_id=shift_id,
        part_id=part_id,
    )


@router.get("/dashboards/b", response_model=DashboardResponse)
def get_dashboard_b(
    date_from: date = Query(...),
    date_to: date = Query(...),
    machine_id: str | None = Query(default=None),
    shift_id: str | None = Query(default=None),
    part_id: str | None = Query(default=None),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> DashboardResponse:
    """Dashboard B — Cost Including Downtime Allocation."""
    cid = _require_tenant_id(user)
    return _build_dashboard(
        "B_DOWNTIME_ALLOCATED",
        db,
        cid,
        date_from=date_from,
        date_to=date_to,
        machine_id=machine_id,
        shift_id=shift_id,
        part_id=part_id,
    )


@router.get("/analytics/machines")
def analytics_machines(
    date_from: date = Query(...),
    date_to: date = Query(...),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """MQ1: Machine ranking by direct cost, allocated downtime cost, and data quality."""
    cid = _require_tenant_id(user)
    cost_rows, _, _ = _load_filtered_data(db, cid, date_from=date_from, date_to=date_to)
    machines = {
        m.id: m
        for m in db.scalars(select(Machine).where(Machine.company_id == cid))
    }
    by_machine: dict[uuid.UUID, dict[str, Decimal | int]] = defaultdict(
        lambda: {"runs": 0, "direct": ZERO, "downtime": ZERO, "breakdown": ZERO, "blockage": ZERO}
    )
    for c in cost_rows:
        agg = by_machine[c.machine_id]
        agg["runs"] = int(agg["runs"]) + 1
        agg["direct"] = Decimal(agg["direct"]) + (c.batch_direct_cost or ZERO)
        agg["downtime"] = Decimal(agg["downtime"]) + c.allocated_downtime_total
        agg["breakdown"] = Decimal(agg["breakdown"]) + c.allocated_breakdown_cost
        agg["blockage"] = Decimal(agg["blockage"]) + c.allocated_blockage_cost

    ranked = sorted(by_machine.items(), key=lambda kv: kv[1]["downtime"], reverse=True)
    return [
        {
            "machine_id": str(mid),
            "machine_code": machines[mid].code if mid in machines else str(mid),
            "runs": agg["runs"],
            "direct_cost": str(quantize_currency(Decimal(agg["direct"]))),
            "allocated_breakdown_cost": str(quantize_currency(Decimal(agg["breakdown"]))),
            "allocated_blockage_cost": str(quantize_currency(Decimal(agg["blockage"]))),
            "allocated_downtime_total": str(quantize_currency(Decimal(agg["downtime"]))),
        }
        for mid, agg in ranked
    ]


@router.get("/reports/export", response_class=PlainTextResponse)
def export_report_csv(
    request: Request,
    view: str = Query(default="a", pattern="^(a|b)$"),
    date_from: date = Query(...),
    date_to: date = Query(...),
    user: AuthenticatedUser = Depends(require_roles(ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN)),
    db: Session = Depends(get_db),
) -> PlainTextResponse:
    """Audited CSV export with formula-injection protection."""
    cid = _require_tenant_id(user)
    cost_rows, _, _ = _load_filtered_data(db, cid, date_from=date_from, date_to=date_to)
    include_dt = view == "b"

    buf = io.StringIO()
    writer = csv.writer(buf)
    headers = [
        "production_date",
        "production_entry_id",
        "data_quality",
        "standard_cycle_sec",
        "actual_cycle_sec",
        "batch_direct_cost",
    ]
    if include_dt:
        headers.extend(["allocated_breakdown_cost", "allocated_blockage_cost", "batch_total_cost"])
    writer.writerow(headers)

    for c in cost_rows:
        row: list[object] = [
            c.production_date.isoformat(),
            str(c.production_entry_id),
            c.data_quality,
            c.standard_cycle_sec,
            c.actual_cycle_sec,
            c.batch_direct_cost,
        ]
        if include_dt:
            row.extend([c.allocated_breakdown_cost, c.allocated_blockage_cost, c.batch_total_cost])
        writer.writerow([sanitize_csv_cell(v) for v in row])

    write_audit_log(
        db,
        company_id=cid,
        actor=user,
        action="report.export",
        entity_type="costing_report",
        after={"view": view, "date_from": str(date_from), "date_to": str(date_to), "rows": len(cost_rows)},
        request_id=getattr(request.state, "request_id", None),
    )
    db.commit()

    return PlainTextResponse(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="costforge_dashboard_{view}.csv"'},
    )
