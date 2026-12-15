"""DB integration service wrapping the pure Decimal costing engine (Phase 2)."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..models.costing import CostingResult, UnallocatedDowntimeLossRow
from ..models.imports import DowntimeEntry, ProductionEntry
from ..models.masters import CycleTimeStandard, MachineRate
from ..models.tenancy import CompanySettings
from .engine import run_costing_batch
from .rounding import RoundingMode
from .types import (
    CostingSettings,
    CycleStandardRecord,
    DowntimeAllocationMethod,
    DowntimeCategory,
    DowntimeRecord,
    MachineRateRecord,
    OtherDowntimePolicy,
    PriceTaxTreatment,
    ProductiveTimeMode,
    QualityCostTreatment,
    ReworkTreatment,
    RunInput,
)


def load_costing_settings(db: Session, company_id: uuid.UUID) -> CostingSettings:
    row = db.get(CompanySettings, company_id)
    if row is None:
        return CostingSettings()
    return CostingSettings(
        productive_time_mode=ProductiveTimeMode(row.productive_time_mode),
        quality_cost_treatment=QualityCostTreatment(row.quality_cost_treatment),
        rework_treatment=ReworkTreatment(row.rework_treatment),
        downtime_allocation_method=DowntimeAllocationMethod(row.downtime_allocation_method),
        other_downtime_policy=OtherDowntimePolicy(row.other_downtime_policy),
        price_tax_treatment=PriceTaxTreatment(row.price_tax_treatment),
        rounding_mode=RoundingMode(row.rounding_mode),
        currency_decimal_places=row.currency_decimal_places,
        unit_cost_decimal_places=row.unit_cost_decimal_places,
    )


def mark_costing_results_stale(
    db: Session,
    company_id: uuid.UUID,
    *,
    effective_from: date,
    machine_id: uuid.UUID | None = None,
) -> int:
    """Flag affected active costing_results as stale after a back-dated master edit."""
    stmt = (
        update(CostingResult)
        .where(
            CostingResult.company_id == company_id,
            CostingResult.superseded_at.is_(None),
            CostingResult.production_date >= effective_from,
        )
        .values(is_stale=True)
    )
    if machine_id is not None:
        stmt = stmt.where(CostingResult.machine_id == machine_id)
    res = db.execute(stmt)
    return int(res.rowcount or 0)


def recalculate_period(
    db: Session,
    company_id: uuid.UUID,
    *,
    date_from: date,
    date_to: date,
) -> dict[str, int | str]:
    """Recompute costing_results & unallocated_downtime_losses for [date_from, date_to].

    Supersedes prior active rows (never destroys historical auditability).
    """
    now = datetime.now(timezone.utc)
    cfg = load_costing_settings(db, company_id)

    prod_rows = list(
        db.scalars(
            select(ProductionEntry).where(
                ProductionEntry.company_id == company_id,
                ProductionEntry.voided_at.is_(None),
                ProductionEntry.production_date >= date_from,
                ProductionEntry.production_date <= date_to,
            )
        )
    )
    dt_rows = list(
        db.scalars(
            select(DowntimeEntry).where(
                DowntimeEntry.company_id == company_id,
                DowntimeEntry.voided_at.is_(None),
                DowntimeEntry.production_date >= date_from,
                DowntimeEntry.production_date <= date_to,
            )
        )
    )
    rate_rows = list(
        db.scalars(select(MachineRate).where(MachineRate.company_id == company_id))
    )
    std_rows = list(
        db.scalars(select(CycleTimeStandard).where(CycleTimeStandard.company_id == company_id))
    )

    runs = [
        RunInput(
            entry_id=str(p.id),
            production_date=p.production_date,
            shift_id=str(p.shift_id),
            machine_id=str(p.machine_id),
            part_id=str(p.part_id),
            routing_operation_id=str(p.routing_operation_id),
            elapsed_seconds=p.elapsed_seconds,
            productive_seconds=p.productive_seconds,
            setup_changeover_seconds=p.setup_changeover_seconds or 0,
            total_produced_qty=p.total_produced_qty,
            accepted_qty=p.accepted_qty,
            rejected_qty=p.rejected_qty,
            rework_qty=p.rework_qty,
            scrap_value=p.scrap_value,
        )
        for p in prod_rows
    ]
    downtimes = [
        DowntimeRecord(
            id=str(d.id),
            production_date=d.production_date,
            shift_id=str(d.shift_id),
            machine_id=str(d.machine_id),
            category=DowntimeCategory(d.category),
            duration_minutes=d.duration_minutes,
            reason_code=d.reason_code,
        )
        for d in dt_rows
    ]
    rates = [
        MachineRateRecord(
            id=str(r.id),
            machine_id=str(r.machine_id),
            hourly_rate=r.hourly_rate,
            effective_from=r.effective_from,
            effective_to=r.effective_to,
            includes_downtime_allowance=r.includes_downtime_allowance,
        )
        for r in rate_rows
    ]
    standards = [
        CycleStandardRecord(
            id=str(s.id),
            routing_operation_id=str(s.routing_operation_id),
            machine_id=str(s.machine_id) if s.machine_id else None,
            standard_cycle_seconds=s.standard_cycle_seconds,
            revision=s.revision,
            effective_from=s.effective_from,
            effective_to=s.effective_to,
        )
        for s in std_rows
    ]

    # Supersede existing active rows for the period
    db.execute(
        update(CostingResult)
        .where(
            CostingResult.company_id == company_id,
            CostingResult.superseded_at.is_(None),
            CostingResult.production_date >= date_from,
            CostingResult.production_date <= date_to,
        )
        .values(superseded_at=now)
    )
    db.execute(
        update(UnallocatedDowntimeLossRow)
        .where(
            UnallocatedDowntimeLossRow.company_id == company_id,
            UnallocatedDowntimeLossRow.superseded_at.is_(None),
            UnallocatedDowntimeLossRow.production_date >= date_from,
            UnallocatedDowntimeLossRow.production_date <= date_to,
        )
        .values(superseded_at=now)
    )

    results, dt_out = run_costing_batch(runs, downtimes, rates, standards, cfg)

    for res in results:
        db.add(
            CostingResult(
                company_id=company_id,
                production_entry_id=uuid.UUID(res.entry_id),
                production_date=res.production_date,
                shift_id=uuid.UUID(res.shift_id),
                machine_id=uuid.UUID(res.machine_id),
                part_id=uuid.UUID(res.part_id),
                routing_operation_id=uuid.UUID(res.routing_operation_id),
                engine_version=res.engine_version,
                machine_rate_id=uuid.UUID(res.machine_rate_id) if res.machine_rate_id else None,
                cycle_standard_id=(
                    uuid.UUID(res.cycle_standard_id) if res.cycle_standard_id else None
                ),
                hourly_rate_used=res.hourly_rate_used,
                standard_cycle_sec=res.standard_cycle_sec,
                actual_cycle_sec=res.actual_cycle_sec,
                cycle_variance_sec=res.cycle_variance_sec,
                cycle_variance_pct=res.cycle_variance_pct,
                standard_cost_per_piece=res.standard_cost_per_piece,
                actual_direct_cost_per_piece=res.actual_direct_cost_per_piece,
                batch_direct_cost=res.batch_direct_cost,
                rework_pool_cost=res.rework_pool_cost,
                scrap_value=res.scrap_value,
                productive_seconds_used=res.productive_seconds_used,
                productive_time_source=res.productive_time_source.value,
                allocated_breakdown_cost=res.allocated_breakdown_cost,
                allocated_blockage_cost=res.allocated_blockage_cost,
                allocated_other_cost=res.allocated_other_cost,
                allocated_downtime_total=res.allocated_downtime_total,
                batch_total_cost=res.batch_total_cost,
                data_quality=res.data_quality.value,
                quality_notes_json=list(res.quality_notes),
                settings_snapshot_json=res.settings_snapshot,
                is_stale=False,
                computed_at=now,
            )
        )

    for loss in dt_out.unallocated_losses:
        db.add(
            UnallocatedDowntimeLossRow(
                company_id=company_id,
                production_date=loss.production_date,
                shift_id=uuid.UUID(loss.shift_id),
                machine_id=uuid.UUID(loss.machine_id),
                breakdown_cost=loss.breakdown_cost,
                blockage_cost=loss.blockage_cost,
                other_cost=loss.other_cost,
                total_unallocated_cost=loss.total_unallocated_cost,
                tracked_other_excluded_cost=loss.tracked_other_excluded_cost,
                reason=loss.reason,
                computed_at=now,
            )
        )

    db.flush()
    return {
        "recalculated_runs": len(results),
        "unallocated_buckets": len(dt_out.unallocated_losses),
        "total_allocatable_cost": str(dt_out.total_allocatable_cost),
        "total_allocated_cost": str(dt_out.total_allocated_cost),
        "total_unallocated_cost": str(dt_out.total_unallocated_cost),
    }
