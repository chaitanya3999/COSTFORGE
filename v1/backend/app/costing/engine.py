"""Pure, deterministic, Decimal-only costing engine for CostForge.

Implements all formulas and invariants specified in docs/analysis/04-costing-specification.md.
Zero ORM, DB, or HTTP dependencies. Strictly forbids float arithmetic.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from .rounding import (
    HUNDRED,
    SECONDS_PER_HOUR,
    SIXTY,
    ZERO,
    quantize_currency,
    quantize_internal,
    quantize_pct,
    quantize_unit_cost,
    require_decimal,
)
from .types import (
    CostingSettings,
    CycleStandardRecord,
    DataQuality,
    DowntimeAllocationMethod,
    DowntimeAllocationOutput,
    DowntimeCategory,
    DowntimeRecord,
    MachineRateRecord,
    MachineUtilisationResult,
    OtherDowntimePolicy,
    PartProfitabilitySummary,
    PriceTaxTreatment,
    ProductiveTimeMode,
    ProductiveTimeSource,
    QualityCostTreatment,
    ReworkTreatment,
    RoutingOperationInput,
    RunCostingResult,
    RunInput,
    UnallocatedDowntimeLoss,
)

ENGINE_VERSION = "1.0.0"


def _is_effective(effective_from: date, effective_to: date | None, on_date: date) -> bool:
    return effective_from <= on_date and (effective_to is None or on_date <= effective_to)


def derive_elapsed_seconds(
    production_date: date,
    run_start: time,
    run_end: time,
) -> int:
    """Compute elapsed seconds between run_start and run_end.

    Supports overnight shifts (e.g. Shift C 22:00-06:00) where production_date
    is always the shift-start date.
    """
    start_dt = datetime.combine(production_date, run_start)
    end_dt = datetime.combine(production_date, run_end)
    if end_dt < start_dt:
        end_dt += timedelta(days=1)
    elapsed = int((end_dt - start_dt).total_seconds())
    if elapsed <= 0:
        raise ValueError("elapsed_seconds must be positive; run_end cannot equal run_start")
    return elapsed


def resolve_machine_rate(
    rates: list[MachineRateRecord],
    machine_id: str,
    on_date: date,
) -> MachineRateRecord | None:
    """Return the effective MachineRateRecord for machine_id on on_date."""
    matches = [
        r
        for r in rates
        if r.machine_id == machine_id and _is_effective(r.effective_from, r.effective_to, on_date)
    ]
    if not matches:
        return None
    matches.sort(key=lambda r: r.effective_from, reverse=True)
    return matches[0]


def resolve_cycle_standard(
    standards: list[CycleStandardRecord],
    routing_operation_id: str,
    machine_id: str,
    on_date: date,
) -> CycleStandardRecord | None:
    """Lookup precedence: machine-specific override > operation default (machine_id=None)."""
    active = [
        s
        for s in standards
        if s.routing_operation_id == routing_operation_id
        and _is_effective(s.effective_from, s.effective_to, on_date)
    ]
    machine_specific = [s for s in active if s.machine_id == machine_id]
    if machine_specific:
        machine_specific.sort(key=lambda s: (s.revision, s.effective_from), reverse=True)
        return machine_specific[0]

    defaults = [s for s in active if s.machine_id is None]
    if defaults:
        defaults.sort(key=lambda s: (s.revision, s.effective_from), reverse=True)
        return defaults[0]

    return None


def resolve_productive_seconds(
    run: RunInput,
    mode: ProductiveTimeMode,
) -> tuple[int | None, ProductiveTimeSource, DataQuality, list[str]]:
    """Resolve productive machining seconds and corresponding data-quality label.

    Elapsed start-to-end time is NEVER silently treated as verified productive time.
    """
    notes: list[str] = []

    if mode == ProductiveTimeMode.ELAPSED_MINUS_RECORDED_DEDUCTIONS:
        deductions = (
            run.overlapping_break_seconds
            + run.setup_changeover_seconds
            + run.prorated_downtime_seconds
        )
        derived = max(0, run.elapsed_seconds - deductions)
        notes.append("DERIVED_FROM_ELAPSED")
        return derived, ProductiveTimeSource.DERIVED_MINUS_DEDUCTIONS, DataQuality.ESTIMATED, notes

    if run.productive_seconds is not None:
        if run.productive_seconds < 0:
            raise ValueError("productive_seconds cannot be negative")
        return (
            run.productive_seconds,
            ProductiveTimeSource.VERIFIED_REPORTED,
            DataQuality.ACTUAL,
            notes,
        )

    if mode == ProductiveTimeMode.REQUIRE_VERIFIED_ELSE_INCOMPLETE:
        notes.append("MISSING_PRODUCTIVE_TIME")
        return None, ProductiveTimeSource.MISSING, DataQuality.INCOMPLETE, notes

    # REQUIRE_VERIFIED_ELSE_ESTIMATED
    deductions = (
        run.overlapping_break_seconds
        + run.setup_changeover_seconds
        + run.prorated_downtime_seconds
    )
    derived = max(0, run.elapsed_seconds - deductions)
    notes.append("PRODUCTIVE_TIME_ESTIMATED_FROM_ELAPSED")
    return derived, ProductiveTimeSource.DERIVED_MINUS_DEDUCTIONS, DataQuality.ESTIMATED, notes


def normalize_price_excl_gst(
    selling_price: Decimal,
    tax_treatment: PriceTaxTreatment,
    gst_rate_pct: Decimal = ZERO,
) -> Decimal:
    """Normalize customer selling price to GST-exclusive basis using Decimal arithmetic."""
    price = require_decimal(selling_price, "selling_price")
    gst = require_decimal(gst_rate_pct, "gst_rate_pct")
    if tax_treatment == PriceTaxTreatment.EXCLUSIVE_OF_GST:
        return quantize_internal(price)
    divisor = Decimal("1") + (gst / HUNDRED)
    if divisor <= ZERO:
        raise ValueError("GST divisor must be positive")
    return quantize_internal(price / divisor)


def calculate_setup_direct_cost(
    run: RunInput,
    rate: MachineRateRecord | None,
    standard: CycleStandardRecord | None,
    settings: CostingSettings,
) -> RunCostingResult:
    """Calculate setup-level direct costing for a single production_entry.

    Does NOT compute revenue, profit, or margin (computed strictly at part level
    to prevent double-counting on multi-setup parts).
    """
    notes: list[str] = []
    prod_sec, prod_source, quality, prod_notes = resolve_productive_seconds(
        run, settings.productive_time_mode
    )
    notes.extend(prod_notes)

    hourly_rate = require_decimal(rate.hourly_rate, "hourly_rate") if rate is not None else None
    if rate is None:
        notes.append("MISSING_MACHINE_RATE")
        quality = DataQuality.INCOMPLETE
    elif rate.includes_downtime_allowance:
        notes.append("RATE_INCLUDES_DOWNTIME_ALLOWANCE")

    std_cycle: Decimal | None = None
    std_cost_per_pc: Decimal | None = None
    if standard is None:
        notes.append("MISSING_CYCLE_STANDARD")
        if quality == DataQuality.ACTUAL:
            quality = DataQuality.INCOMPLETE
    else:
        std_cycle = Decimal(standard.standard_cycle_seconds)
        if hourly_rate is not None:
            std_cost_per_pc = quantize_internal((hourly_rate * std_cycle) / SECONDS_PER_HOUR)

    if run.total_produced_qty == 0:
        notes.append("ZERO_QUANTITY")
        quality = DataQuality.INCOMPLETE

    actual_cycle: Decimal | None = None
    cycle_var_sec: Decimal | None = None
    cycle_var_pct: Decimal | None = None
    batch_direct: Decimal | None = None
    actual_direct_per_pc: Decimal | None = None
    rework_pool = ZERO
    scrap_val = quantize_internal(require_decimal(run.scrap_value, "scrap_value"))

    if prod_sec is not None and run.total_produced_qty > 0:
        actual_cycle = quantize_internal(Decimal(prod_sec) / Decimal(run.total_produced_qty))
        if std_cycle is not None and std_cycle > ZERO:
            cycle_var_sec = quantize_internal(actual_cycle - std_cycle)
            cycle_var_pct = quantize_internal(((actual_cycle - std_cycle) / std_cycle) * HUNDRED)

        if hourly_rate is not None:
            productive_hours = Decimal(prod_sec) / SECONDS_PER_HOUR
            batch_direct = quantize_internal(hourly_rate * productive_hours)
            actual_direct_per_pc = quantize_internal(
                batch_direct / Decimal(run.total_produced_qty)
            )
            if (
                settings.rework_treatment == ReworkTreatment.SEPARATE_REWORK_POOL
                and run.rework_qty > 0
            ):
                rework_pool = quantize_internal(
                    batch_direct * (Decimal(run.rework_qty) / Decimal(run.total_produced_qty))
                )

    return RunCostingResult(
        entry_id=run.entry_id,
        production_date=run.production_date,
        shift_id=run.shift_id,
        machine_id=run.machine_id,
        part_id=run.part_id,
        routing_operation_id=run.routing_operation_id,
        engine_version=ENGINE_VERSION,
        machine_rate_id=rate.id if rate is not None else None,
        cycle_standard_id=standard.id if standard is not None else None,
        hourly_rate_used=quantize_internal(hourly_rate) if hourly_rate is not None else None,
        standard_cycle_sec=quantize_internal(std_cycle) if std_cycle is not None else None,
        actual_cycle_sec=actual_cycle,
        cycle_variance_sec=cycle_var_sec,
        cycle_variance_pct=cycle_var_pct,
        standard_cost_per_piece=std_cost_per_pc,
        actual_direct_cost_per_piece=actual_direct_per_pc,
        batch_direct_cost=batch_direct,
        rework_pool_cost=rework_pool,
        scrap_value=scrap_val,
        productive_seconds_used=prod_sec,
        productive_time_source=prod_source,
        allocated_breakdown_cost=ZERO,
        allocated_blockage_cost=ZERO,
        allocated_other_cost=ZERO,
        allocated_downtime_total=ZERO,
        batch_total_cost=batch_direct,
        data_quality=quality,
        quality_notes=tuple(notes),
        settings_snapshot=settings.to_snapshot_dict(),
    )


def calculate_downtime_allocation(
    runs: list[RunInput],
    direct_results: dict[str, RunCostingResult],
    downtimes: list[DowntimeRecord],
    rates: list[MachineRateRecord],
    settings: CostingSettings,
) -> DowntimeAllocationOutput:
    """Allocate machine/shift downtime proportionally without dumping across shifts.

    Guarantees INV-01: allocated + unallocated == total_allocatable_cost.
    Guarantees INV-03: zero allocation when rate.includes_downtime_allowance is True.
    """
    runs_by_bucket: dict[tuple[date, str, str], list[RunInput]] = defaultdict(list)
    for run in runs:
        runs_by_bucket[(run.production_date, run.shift_id, run.machine_id)].append(run)

    dt_by_bucket: dict[tuple[date, str, str], list[DowntimeRecord]] = defaultdict(list)
    for dt in downtimes:
        dt_by_bucket[(dt.production_date, dt.shift_id, dt.machine_id)].append(dt)

    per_entry: dict[str, tuple[Decimal, Decimal, Decimal]] = {
        r.entry_id: (ZERO, ZERO, ZERO) for r in runs
    }
    unallocated_losses: list[UnallocatedDowntimeLoss] = []

    total_allocatable = ZERO
    total_allocated = ZERO
    total_unallocated = ZERO
    total_other_excluded = ZERO

    for bucket, bucket_dts in sorted(dt_by_bucket.items()):
        prod_date, shift_id, machine_id = bucket
        rate = resolve_machine_rate(rates, machine_id, prod_date)
        if rate is None:
            continue

        hourly_rate = require_decimal(rate.hourly_rate, "hourly_rate")
        bkdn_min = sum(
            (d.duration_minutes for d in bucket_dts if d.category == DowntimeCategory.BREAKDOWN),
            0,
        )
        blk_min = sum(
            (d.duration_minutes for d in bucket_dts if d.category == DowntimeCategory.BLOCKAGE),
            0,
        )
        oth_min = sum(
            (d.duration_minutes for d in bucket_dts if d.category == DowntimeCategory.OTHER),
            0,
        )

        bkdn_cost = (Decimal(bkdn_min) / SIXTY) * hourly_rate
        blk_cost = (Decimal(blk_min) / SIXTY) * hourly_rate
        oth_cost_raw = (Decimal(oth_min) / SIXTY) * hourly_rate

        if settings.other_downtime_policy == OtherDowntimePolicy.INCLUDE_IN_ALLOCATION:
            oth_allocatable = oth_cost_raw
        else:
            oth_allocatable = ZERO
            total_other_excluded += oth_cost_raw

        # Single source of truth for rate_basis double-count guard
        if rate.includes_downtime_allowance:
            continue

        bucket_allocatable = bkdn_cost + blk_cost + oth_allocatable
        if bucket_allocatable == ZERO:
            continue
        total_allocatable += bucket_allocatable

        bucket_runs = runs_by_bucket.get(bucket, [])
        if settings.downtime_allocation_method == DowntimeAllocationMethod.QUANTITY_PROPORTIONAL:
            weights: list[tuple[RunInput, Decimal]] = [
                (r, Decimal(r.total_produced_qty)) for r in bucket_runs if r.total_produced_qty > 0
            ]
        else:
            weights = []
            for r in bucket_runs:
                res = direct_results.get(r.entry_id)
                if res is not None and res.productive_seconds_used is not None:
                    if res.productive_seconds_used > 0:
                        weights.append((r, Decimal(res.productive_seconds_used)))

        total_weight = sum((w for _, w in weights), ZERO)
        if total_weight == ZERO:
            unallocated_losses.append(
                UnallocatedDowntimeLoss(
                    production_date=prod_date,
                    shift_id=shift_id,
                    machine_id=machine_id,
                    breakdown_cost=quantize_internal(bkdn_cost),
                    blockage_cost=quantize_internal(blk_cost),
                    other_cost=quantize_internal(oth_allocatable),
                    total_unallocated_cost=quantize_internal(bucket_allocatable),
                    tracked_other_excluded_cost=quantize_internal(
                        oth_cost_raw if oth_allocatable == ZERO else ZERO
                    ),
                    reason="ZERO_ELIGIBLE_PRODUCTIVE_MINUTES",
                )
            )
            total_unallocated += bucket_allocatable
            continue

        for r, weight in weights:
            ratio = weight / total_weight
            alloc_bkdn = bkdn_cost * ratio
            alloc_blk = blk_cost * ratio
            alloc_oth = oth_allocatable * ratio
            per_entry[r.entry_id] = (
                quantize_internal(alloc_bkdn),
                quantize_internal(alloc_blk),
                quantize_internal(alloc_oth),
            )
            total_allocated += alloc_bkdn + alloc_blk + alloc_oth

    return DowntimeAllocationOutput(
        per_entry_allocations=per_entry,
        unallocated_losses=tuple(unallocated_losses),
        total_allocatable_cost=quantize_internal(total_allocatable),
        total_allocated_cost=quantize_internal(total_allocated),
        total_unallocated_cost=quantize_internal(total_unallocated),
        total_other_tracked_separately=quantize_internal(total_other_excluded),
    )


def run_costing_batch(
    runs: list[RunInput],
    downtimes: list[DowntimeRecord],
    rates: list[MachineRateRecord],
    standards: list[CycleStandardRecord],
    settings: CostingSettings | None = None,
) -> tuple[list[RunCostingResult], DowntimeAllocationOutput]:
    """Run the full pure costing engine over a batch of runs and downtime records."""
    cfg = settings or CostingSettings()

    direct_map: dict[str, RunCostingResult] = {}
    for run in runs:
        rate = resolve_machine_rate(rates, run.machine_id, run.production_date)
        std = resolve_cycle_standard(
            standards, run.routing_operation_id, run.machine_id, run.production_date
        )
        direct_map[run.entry_id] = calculate_setup_direct_cost(run, rate, std, cfg)

    dt_output = calculate_downtime_allocation(runs, direct_map, downtimes, rates, cfg)

    final_results: list[RunCostingResult] = []
    for run in runs:
        base = direct_map[run.entry_id]
        alloc_bkdn, alloc_blk, alloc_oth = dt_output.per_entry_allocations.get(
            run.entry_id, (ZERO, ZERO, ZERO)
        )
        alloc_total = quantize_internal(alloc_bkdn + alloc_blk + alloc_oth)
        batch_total = (
            quantize_internal(base.batch_direct_cost + alloc_total)
            if base.batch_direct_cost is not None
            else None
        )
        final_results.append(
            RunCostingResult(
                entry_id=base.entry_id,
                production_date=base.production_date,
                shift_id=base.shift_id,
                machine_id=base.machine_id,
                part_id=base.part_id,
                routing_operation_id=base.routing_operation_id,
                engine_version=base.engine_version,
                machine_rate_id=base.machine_rate_id,
                cycle_standard_id=base.cycle_standard_id,
                hourly_rate_used=base.hourly_rate_used,
                standard_cycle_sec=base.standard_cycle_sec,
                actual_cycle_sec=base.actual_cycle_sec,
                cycle_variance_sec=base.cycle_variance_sec,
                cycle_variance_pct=base.cycle_variance_pct,
                standard_cost_per_piece=base.standard_cost_per_piece,
                actual_direct_cost_per_piece=base.actual_direct_cost_per_piece,
                batch_direct_cost=base.batch_direct_cost,
                rework_pool_cost=base.rework_pool_cost,
                scrap_value=base.scrap_value,
                productive_seconds_used=base.productive_seconds_used,
                productive_time_source=base.productive_time_source,
                allocated_breakdown_cost=alloc_bkdn,
                allocated_blockage_cost=alloc_blk,
                allocated_other_cost=alloc_oth,
                allocated_downtime_total=alloc_total,
                batch_total_cost=batch_total,
                data_quality=base.data_quality,
                quality_notes=base.quality_notes,
                settings_snapshot=base.settings_snapshot,
            )
        )

    return final_results, dt_output


def _saleable_unit_cost(
    batch_cost: Decimal,
    rework_pool: Decimal,
    scrap_value: Decimal,
    total_produced: int,
    accepted_qty: int,
    settings: CostingSettings,
) -> tuple[Decimal | None, list[str]]:
    notes: list[str] = []
    attributable = batch_cost
    if settings.rework_treatment == ReworkTreatment.SEPARATE_REWORK_POOL:
        attributable -= rework_pool

    if settings.quality_cost_treatment == QualityCostTreatment.TOTAL_PRODUCED_BASIS:
        if total_produced <= 0:
            notes.append("ZERO_QUANTITY")
            return None, notes
        return attributable / Decimal(total_produced), notes

    if settings.quality_cost_treatment == QualityCostTreatment.ACCEPTED_ONLY_NET_SCRAP_VALUE:
        attributable -= scrap_value

    if accepted_qty <= 0:
        notes.append("ZERO_ACCEPTED_QTY")
        return None, notes
    return attributable / Decimal(accepted_qty), notes


def aggregate_part_profitability(
    part_id: str,
    routing_operations: list[RoutingOperationInput],
    runs: list[RunInput],
    results: list[RunCostingResult],
    selling_price_excl_gst: Decimal | None,
    settings: CostingSettings | None = None,
) -> PartProfitabilitySummary:
    """Compute part-level revenue, profit/(loss) & machine-cost margin.

    Uses the final routing operation's accepted_qty so multi-setup parts NEVER
    double-count revenue and earlier-setup rejects flow into final saleable cost.
    """
    cfg = settings or CostingSettings()
    notes: list[str] = []

    part_ops = sorted(
        (op for op in routing_operations if op.part_id == part_id),
        key=lambda op: op.sequence,
    )
    part_runs = [r for r in runs if r.part_id == part_id]
    part_results = [res for res in results if res.part_id == part_id]

    if not part_ops:
        notes.append("MISSING_ROUTING_OPERATIONS")
        return PartProfitabilitySummary(
            part_id=part_id,
            total_standard_cost_per_piece=None,
            total_batch_direct_cost=ZERO,
            total_batch_downtime_alloc=ZERO,
            total_batch_rework_pool=ZERO,
            total_batch_scrap_value=ZERO,
            total_batch_cost_direct=ZERO,
            total_batch_cost_with_downtime=ZERO,
            final_accepted_qty=0,
            total_produced_final_op=0,
            saleable_cost_per_piece_direct=None,
            saleable_cost_per_piece_with_downtime=None,
            selling_price_excl_gst=(
                quantize_unit_cost(
                    require_decimal(selling_price_excl_gst),
                    decimal_places=cfg.unit_cost_decimal_places,
                    rounding_mode=cfg.rounding_mode,
                )
                if selling_price_excl_gst is not None
                else None
            ),
            revenue=None,
            profit_loss_direct=None,
            profit_loss_with_downtime=None,
            machine_cost_margin_pct_direct=None,
            machine_cost_margin_pct_with_downtime=None,
            data_quality=DataQuality.INCOMPLETE,
            quality_notes=tuple(notes),
        )

    present_op_ids = {r.routing_operation_id for r in part_runs}
    missing_ops = [op.setup_code for op in part_ops if op.id not in present_op_ids]
    overall_quality = DataQuality.ACTUAL
    if missing_ops:
        overall_quality = DataQuality.INCOMPLETE
        notes.append("MISSING_ROUTING_OPERATION_RUNS")

    for res in part_results:
        if res.data_quality == DataQuality.INCOMPLETE:
            overall_quality = DataQuality.INCOMPLETE
        elif res.data_quality == DataQuality.ESTIMATED and overall_quality == DataQuality.ACTUAL:
            overall_quality = DataQuality.ESTIMATED

    # Sum unrounded batch figures once
    total_direct = sum(
        (res.batch_direct_cost for res in part_results if res.batch_direct_cost is not None), ZERO
    )
    total_dt = sum((res.allocated_downtime_total for res in part_results), ZERO)
    total_rework = sum((res.rework_pool_cost for res in part_results), ZERO)
    total_scrap = sum((res.scrap_value for res in part_results), ZERO)
    total_with_dt = total_direct + total_dt

    # Sum standard cost per piece across distinct operations
    std_by_op: dict[str, Decimal] = {}
    for res in part_results:
        if res.standard_cost_per_piece is not None and res.routing_operation_id not in std_by_op:
            std_by_op[res.routing_operation_id] = res.standard_cost_per_piece
    total_std_per_pc = (
        quantize_unit_cost(
            sum(std_by_op.values(), ZERO),
            decimal_places=cfg.unit_cost_decimal_places,
            rounding_mode=cfg.rounding_mode,
        )
        if len(std_by_op) == len(part_ops)
        else None
    )

    final_op = part_ops[-1]
    final_op_runs = [r for r in part_runs if r.routing_operation_id == final_op.id]
    final_accepted_qty = sum((r.accepted_qty for r in final_op_runs), 0)
    final_produced_qty = sum((r.total_produced_qty for r in final_op_runs), 0)

    unit_direct_raw, unit_notes = _saleable_unit_cost(
        total_direct, total_rework, total_scrap, final_produced_qty, final_accepted_qty, cfg
    )
    unit_with_dt_raw, _ = _saleable_unit_cost(
        total_with_dt, total_rework, total_scrap, final_produced_qty, final_accepted_qty, cfg
    )
    if unit_notes:
        notes.extend(unit_notes)
        overall_quality = DataQuality.INCOMPLETE

    price_dec = (
        require_decimal(selling_price_excl_gst, "selling_price_excl_gst")
        if selling_price_excl_gst is not None
        else None
    )
    revenue_raw: Decimal | None = None
    profit_direct_raw: Decimal | None = None
    profit_dt_raw: Decimal | None = None
    margin_direct_raw: Decimal | None = None
    margin_dt_raw: Decimal | None = None

    if price_dec is None:
        notes.append("MISSING_CUSTOMER_PRICE")
        overall_quality = DataQuality.INCOMPLETE
    elif final_accepted_qty > 0:
        revenue_raw = price_dec * Decimal(final_accepted_qty)
        cost_direct_net = total_direct - (
            total_rework
            if cfg.rework_treatment == ReworkTreatment.SEPARATE_REWORK_POOL
            else ZERO
        ) - (
            total_scrap
            if cfg.quality_cost_treatment == QualityCostTreatment.ACCEPTED_ONLY_NET_SCRAP_VALUE
            else ZERO
        )
        cost_dt_net = cost_direct_net + total_dt

        profit_direct_raw = revenue_raw - cost_direct_net
        profit_dt_raw = revenue_raw - cost_dt_net
        if revenue_raw > ZERO:
            margin_direct_raw = (profit_direct_raw / revenue_raw) * HUNDRED
            margin_dt_raw = (profit_dt_raw / revenue_raw) * HUNDRED
        else:
            notes.append("ZERO_REVENUE")
    else:
        notes.append("ZERO_ACCEPTED_QTY")

    round_c = lambda v: quantize_currency(
        v, decimal_places=cfg.currency_decimal_places, rounding_mode=cfg.rounding_mode
    )
    round_u = lambda v: quantize_unit_cost(
        v, decimal_places=cfg.unit_cost_decimal_places, rounding_mode=cfg.rounding_mode
    )

    return PartProfitabilitySummary(
        part_id=part_id,
        total_standard_cost_per_piece=total_std_per_pc,
        total_batch_direct_cost=round_c(total_direct),
        total_batch_downtime_alloc=round_c(total_dt),
        total_batch_rework_pool=round_c(total_rework),
        total_batch_scrap_value=round_c(total_scrap),
        total_batch_cost_direct=round_c(total_direct),
        total_batch_cost_with_downtime=round_c(total_with_dt),
        final_accepted_qty=final_accepted_qty,
        total_produced_final_op=final_produced_qty,
        saleable_cost_per_piece_direct=(
            round_u(unit_direct_raw) if unit_direct_raw is not None else None
        ),
        saleable_cost_per_piece_with_downtime=(
            round_u(unit_with_dt_raw) if unit_with_dt_raw is not None else None
        ),
        selling_price_excl_gst=round_u(price_dec) if price_dec is not None else None,
        revenue=round_c(revenue_raw) if revenue_raw is not None else None,
        profit_loss_direct=round_c(profit_direct_raw) if profit_direct_raw is not None else None,
        profit_loss_with_downtime=round_c(profit_dt_raw) if profit_dt_raw is not None else None,
        machine_cost_margin_pct_direct=(
            quantize_pct(margin_direct_raw, rounding_mode=cfg.rounding_mode)
            if margin_direct_raw is not None
            else None
        ),
        machine_cost_margin_pct_with_downtime=(
            quantize_pct(margin_dt_raw, rounding_mode=cfg.rounding_mode)
            if margin_dt_raw is not None
            else None
        ),
        data_quality=overall_quality,
        quality_notes=tuple(dict.fromkeys(notes)),
    )


def calculate_machine_utilisation(
    nominal_minutes: int,
    break_minutes: int,
    productive_seconds: int,
    downtime_seconds: int,
    *,
    rounding_mode: CostingSettings | None = None,
) -> MachineUtilisationResult:
    """Calculate shift/period machine utilisation metrics."""
    rmode = (rounding_mode or CostingSettings()).rounding_mode
    available_sec = max(0, (nominal_minutes - break_minutes) * 60)
    if available_sec == 0:
        return MachineUtilisationResult(
            shift_available_seconds=0,
            productive_seconds=productive_seconds,
            downtime_seconds=downtime_seconds,
            productive_utilisation_pct=None,
            downtime_rate_pct=None,
        )
    prod_pct = quantize_pct(
        (Decimal(productive_seconds) / Decimal(available_sec)) * HUNDRED, rounding_mode=rmode
    )
    dt_pct = quantize_pct(
        (Decimal(downtime_seconds) / Decimal(available_sec)) * HUNDRED, rounding_mode=rmode
    )
    return MachineUtilisationResult(
        shift_available_seconds=available_sec,
        productive_seconds=productive_seconds,
        downtime_seconds=downtime_seconds,
        productive_utilisation_pct=prod_pct,
        downtime_rate_pct=dt_pct,
    )
