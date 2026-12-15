"""Pure domain dataclasses & enums for the CostForge costing engine.

Contains zero ORM, FastAPI, or database dependencies.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, time
from decimal import Decimal
from enum import StrEnum

from .rounding import RoundingMode


class DataQuality(StrEnum):
    ACTUAL = "actual"
    ESTIMATED = "estimated"
    INCOMPLETE = "incomplete"


class ProductiveTimeMode(StrEnum):
    REQUIRE_VERIFIED_ELSE_ESTIMATED = "require_verified_else_estimated"
    REQUIRE_VERIFIED_ELSE_INCOMPLETE = "require_verified_else_incomplete"
    ELAPSED_MINUS_RECORDED_DEDUCTIONS = "elapsed_minus_recorded_deductions"


class ProductiveTimeSource(StrEnum):
    VERIFIED_REPORTED = "verified_reported"
    DERIVED_MINUS_DEDUCTIONS = "derived_minus_deductions"
    MISSING = "missing"


class QualityCostTreatment(StrEnum):
    ACCEPTED_ONLY_NO_SCRAP_CREDIT = "accepted_only_no_scrap_credit"
    ACCEPTED_ONLY_NET_SCRAP_VALUE = "accepted_only_net_scrap_value"
    TOTAL_PRODUCED_BASIS = "total_produced_basis"


class ReworkTreatment(StrEnum):
    EXCLUDE_FROM_ACCEPTED = "exclude_from_accepted"
    SEPARATE_REWORK_POOL = "separate_rework_pool"


class DowntimeCategory(StrEnum):
    BREAKDOWN = "breakdown"
    BLOCKAGE = "blockage"
    OTHER = "other"


class OtherDowntimePolicy(StrEnum):
    TRACK_SEPARATELY_EXCLUDE = "track_separately_exclude_from_allocation"
    INCLUDE_IN_ALLOCATION = "include_other_in_downtime_allocation"


class DowntimeAllocationMethod(StrEnum):
    PROPORTIONAL_PRODUCTIVE_MINUTES = "proportional_productive_minutes"
    QUANTITY_PROPORTIONAL = "quantity_proportional"


class PriceTaxTreatment(StrEnum):
    EXCLUSIVE_OF_GST = "exclusive_of_gst"
    INCLUSIVE_OF_GST = "inclusive_of_gst"


@dataclass(frozen=True)
class CostingSettings:
    """Snapshot of tenant-configurable costing rules active at calculation time."""

    productive_time_mode: ProductiveTimeMode = ProductiveTimeMode.REQUIRE_VERIFIED_ELSE_ESTIMATED
    quality_cost_treatment: QualityCostTreatment = (
        QualityCostTreatment.ACCEPTED_ONLY_NO_SCRAP_CREDIT
    )
    rework_treatment: ReworkTreatment = ReworkTreatment.EXCLUDE_FROM_ACCEPTED
    downtime_allocation_method: DowntimeAllocationMethod = (
        DowntimeAllocationMethod.PROPORTIONAL_PRODUCTIVE_MINUTES
    )
    other_downtime_policy: OtherDowntimePolicy = OtherDowntimePolicy.TRACK_SEPARATELY_EXCLUDE
    price_tax_treatment: PriceTaxTreatment = PriceTaxTreatment.EXCLUSIVE_OF_GST
    rounding_mode: RoundingMode = RoundingMode.HALF_UP
    currency_decimal_places: int = 2
    unit_cost_decimal_places: int = 2

    def to_snapshot_dict(self) -> dict[str, str | int]:
        return {
            "productive_time_mode": self.productive_time_mode.value,
            "quality_cost_treatment": self.quality_cost_treatment.value,
            "rework_treatment": self.rework_treatment.value,
            "downtime_allocation_method": self.downtime_allocation_method.value,
            "other_downtime_policy": self.other_downtime_policy.value,
            "price_tax_treatment": self.price_tax_treatment.value,
            "rounding_mode": self.rounding_mode.value,
            "currency_decimal_places": self.currency_decimal_places,
            "unit_cost_decimal_places": self.unit_cost_decimal_places,
        }


@dataclass(frozen=True)
class MachineRateRecord:
    """Effective-dated machine hourly rate (single source of truth for rate_basis)."""

    id: str
    machine_id: str
    hourly_rate: Decimal
    effective_from: date
    effective_to: date | None = None
    includes_downtime_allowance: bool = False


@dataclass(frozen=True)
class CycleStandardRecord:
    """Versioned standard cycle time (machine_id=None is the operation default)."""

    id: str
    routing_operation_id: str
    standard_cycle_seconds: int
    effective_from: date
    effective_to: date | None = None
    machine_id: str | None = None
    revision: int = 1


@dataclass(frozen=True)
class RoutingOperationInput:
    """Routing operation metadata for multi-setup part aggregation."""

    id: str
    part_id: str
    sequence: int
    setup_code: str


@dataclass(frozen=True)
class RunInput:
    """One setup-level production run (production_entries row)."""

    entry_id: str
    production_date: date
    shift_id: str
    machine_id: str
    part_id: str
    routing_operation_id: str
    elapsed_seconds: int
    total_produced_qty: int
    accepted_qty: int
    rejected_qty: int
    rework_qty: int = 0
    productive_seconds: int | None = None
    overlapping_break_seconds: int = 0
    setup_changeover_seconds: int = 0
    prorated_downtime_seconds: int = 0
    scrap_value: Decimal = Decimal("0")


@dataclass(frozen=True)
class DowntimeRecord:
    """Once-per-machine-per-shift downtime entry."""

    id: str
    production_date: date
    shift_id: str
    machine_id: str
    category: DowntimeCategory
    duration_minutes: int
    reason_code: str | None = None


@dataclass(frozen=True)
class RunCostingResult:
    """Per-entry costing result (setup-level costs ONLY — NO revenue/profit/margin)."""

    entry_id: str
    production_date: date
    shift_id: str
    machine_id: str
    part_id: str
    routing_operation_id: str
    engine_version: str
    machine_rate_id: str | None
    cycle_standard_id: str | None
    hourly_rate_used: Decimal | None
    standard_cycle_sec: Decimal | None
    actual_cycle_sec: Decimal | None
    cycle_variance_sec: Decimal | None
    cycle_variance_pct: Decimal | None
    standard_cost_per_piece: Decimal | None
    actual_direct_cost_per_piece: Decimal | None
    batch_direct_cost: Decimal | None
    rework_pool_cost: Decimal
    scrap_value: Decimal
    productive_seconds_used: int | None
    productive_time_source: ProductiveTimeSource
    allocated_breakdown_cost: Decimal
    allocated_blockage_cost: Decimal
    allocated_other_cost: Decimal
    allocated_downtime_total: Decimal
    batch_total_cost: Decimal | None
    data_quality: DataQuality
    quality_notes: tuple[str, ...] = field(default_factory=tuple)
    settings_snapshot: dict[str, str | int] = field(default_factory=dict)


@dataclass(frozen=True)
class UnallocatedDowntimeLoss:
    """Downtime cost held separately when eligible productive denominator is zero."""

    production_date: date
    shift_id: str
    machine_id: str
    breakdown_cost: Decimal
    blockage_cost: Decimal
    other_cost: Decimal
    total_unallocated_cost: Decimal
    tracked_other_excluded_cost: Decimal
    reason: str


@dataclass(frozen=True)
class DowntimeAllocationOutput:
    """Result of allocating machine/shift downtime across runs."""

    per_entry_allocations: dict[str, tuple[Decimal, Decimal, Decimal]]
    unallocated_losses: tuple[UnallocatedDowntimeLoss, ...]
    total_allocatable_cost: Decimal
    total_allocated_cost: Decimal
    total_unallocated_cost: Decimal
    total_other_tracked_separately: Decimal


@dataclass(frozen=True)
class PartProfitabilitySummary:
    """Part-level profitability rollup using final routing operation accepted qty."""

    part_id: str
    total_standard_cost_per_piece: Decimal | None
    total_batch_direct_cost: Decimal
    total_batch_downtime_alloc: Decimal
    total_batch_rework_pool: Decimal
    total_batch_scrap_value: Decimal
    total_batch_cost_direct: Decimal
    total_batch_cost_with_downtime: Decimal
    final_accepted_qty: int
    total_produced_final_op: int
    saleable_cost_per_piece_direct: Decimal | None
    saleable_cost_per_piece_with_downtime: Decimal | None
    selling_price_excl_gst: Decimal | None
    revenue: Decimal | None
    profit_loss_direct: Decimal | None
    profit_loss_with_downtime: Decimal | None
    machine_cost_margin_pct_direct: Decimal | None
    machine_cost_margin_pct_with_downtime: Decimal | None
    data_quality: DataQuality
    quality_notes: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class MachineUtilisationResult:
    """Shift or period machine utilisation metrics."""

    shift_available_seconds: int
    productive_seconds: int
    downtime_seconds: int
    productive_utilisation_pct: Decimal | None
    downtime_rate_pct: Decimal | None
