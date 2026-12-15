"""Deterministic 6-area issue detection & alert deduplication engine (PDF p. 5).

AI NEVER replaces the calculation engine. These pure rules detect new or materially
worsening issues and produce verified source metrics.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from decimal import Decimal


@dataclass(frozen=True)
class AlertThresholds:
    cycle_variance_medium_pct: Decimal = Decimal("10")
    cycle_variance_high_pct: Decimal = Decimal("20")
    rejection_rate_pct: Decimal = Decimal("3")
    downtime_minutes_per_shift: int = 30
    breakdown_repeat_count_7d: int = 2
    material_worsening_delta_pct: Decimal = Decimal("5")


@dataclass(frozen=True)
class DetectedSignal:
    fingerprint: str
    category: str  # cycle_time|machine_comparison|breakdown|blockage|rejection|price_vs_cost
    severity: str  # high|medium|low
    title: str
    confirmed_finding: str
    hypotheses: tuple[str, ...]
    recommended_actions: tuple[str, ...]
    estimated_opportunity_note: str | None
    source_metrics: dict[str, str | int]
    metric_value: Decimal
    baseline_value: Decimal | None
    is_price_sensitive: bool
    part_code: str | None = None
    machine_code: str | None = None
    shift_code: str | None = None


def make_alert_fingerprint(
    company_id: str,
    category: str,
    entity_key: str,
) -> str:
    """Stable fingerprint so dashboard refreshes never recreate duplicate alerts."""
    raw = f"{company_id}|{category}|{entity_key}".lower()
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def should_emit_or_escalate(
    *,
    existing_metric_value: Decimal | None,
    new_metric_value: Decimal,
    material_worsening_delta_pct: Decimal,
) -> str:
    """Return 'new', 'worsening', or 'suppress' (deduplicate unchanged/improving issues)."""
    if existing_metric_value is None:
        return "new"
    if existing_metric_value == Decimal("0"):
        return "worsening" if new_metric_value > Decimal("0") else "suppress"
    pct_change = ((new_metric_value - existing_metric_value) / abs(existing_metric_value)) * Decimal(
        "100"
    )
    if pct_change >= material_worsening_delta_pct:
        return "worsening"
    return "suppress"


def detect_cycle_time_issue(
    *,
    company_id: str,
    part_code: str,
    setup_code: str,
    machine_code: str,
    shift_code: str,
    standard_cycle_sec: Decimal,
    actual_cycle_sec: Decimal,
    thresholds: AlertThresholds = AlertThresholds(),
) -> DetectedSignal | None:
    if standard_cycle_sec <= Decimal("0"):
        return None
    var_pct = ((actual_cycle_sec - standard_cycle_sec) / standard_cycle_sec) * Decimal("100")
    if var_pct < thresholds.cycle_variance_medium_pct:
        return None
    severity = "high" if var_pct >= thresholds.cycle_variance_high_pct else "medium"
    var_pct_q = var_pct.quantize(Decimal("0.01"))
    return DetectedSignal(
        fingerprint=make_alert_fingerprint(
            company_id, "cycle_time", f"{part_code}:{setup_code}:{machine_code}"
        ),
        category="cycle_time",
        severity=severity,
        title=f"Cycle time above standard on {part_code} ({setup_code} / {machine_code})",
        confirmed_finding=(
            f"Actual productive cycle time is {actual_cycle_sec.quantize(Decimal('0.01'))} s "
            f"against a {standard_cycle_sec.quantize(Decimal('0.01'))} s standard (+{var_pct_q}%)."
        ),
        hypotheses=(
            "Possible causes to investigate (only where supported by recorded evidence): "
            "tool wear, program/offset changes, fixture condition, or material waiting.",
        ),
        recommended_actions=(
            "Validate productive-time records for this run.",
            "Review CNC/VMC program, tool condition, offsets, and fixture.",
            "Compare this part/setup across other eligible machines.",
            "Monitor subsequent shifts to verify improvement.",
        ),
        estimated_opportunity_note=(
            "Estimate only (not guaranteed savings): quantify monthly impact from validated "
            "productive-time records and machine rate."
        ),
        source_metrics={
            "standard_cycle_sec": str(standard_cycle_sec.quantize(Decimal("0.01"))),
            "actual_cycle_sec": str(actual_cycle_sec.quantize(Decimal("0.01"))),
            "variance_pct": str(var_pct_q),
        },
        metric_value=var_pct_q,
        baseline_value=standard_cycle_sec,
        is_price_sensitive=False,
        part_code=part_code,
        machine_code=machine_code,
        shift_code=shift_code,
    )


def detect_rejection_issue(
    *,
    company_id: str,
    part_code: str,
    machine_code: str,
    total_produced_qty: int,
    rejected_qty: int,
    thresholds: AlertThresholds = AlertThresholds(),
) -> DetectedSignal | None:
    if total_produced_qty <= 0 or rejected_qty <= 0:
        return None
    rate_pct = (Decimal(rejected_qty) / Decimal(total_produced_qty)) * Decimal("100")
    if rate_pct < thresholds.rejection_rate_pct:
        return None
    rate_q = rate_pct.quantize(Decimal("0.01"))
    return DetectedSignal(
        fingerprint=make_alert_fingerprint(company_id, "rejection", f"{part_code}:{machine_code}"),
        category="rejection",
        severity="high" if rate_q >= Decimal("5") else "medium",
        title=f"Elevated rejection rate on {part_code} ({machine_code})",
        confirmed_finding=(
            f"{rejected_qty} rejected out of {total_produced_qty} produced ({rate_q}%)."
        ),
        hypotheses=(
            "Possible causes to investigate: tool wear, fixture alignment, raw material variance, "
            "or inspection criteria drift — verify against rejection reason codes.",
        ),
        recommended_actions=(
            "Inspect top recurring rejection reason codes.",
            "Compare rejection rate against other eligible machines.",
        ),
        estimated_opportunity_note=None,
        source_metrics={
            "total_produced_qty": total_produced_qty,
            "rejected_qty": rejected_qty,
            "rejection_rate_pct": str(rate_q),
        },
        metric_value=rate_q,
        baseline_value=thresholds.rejection_rate_pct,
        is_price_sensitive=False,
        part_code=part_code,
        machine_code=machine_code,
    )


def detect_downtime_issue(
    *,
    company_id: str,
    machine_code: str,
    category: str,  # breakdown | blockage
    duration_minutes: int,
    repeat_count_7d: int,
    thresholds: AlertThresholds = AlertThresholds(),
) -> DetectedSignal | None:
    if category not in ("breakdown", "blockage"):
        return None
    triggered = (
        duration_minutes >= thresholds.downtime_minutes_per_shift
        or repeat_count_7d >= thresholds.breakdown_repeat_count_7d
    )
    if not triggered:
        return None
    return DetectedSignal(
        fingerprint=make_alert_fingerprint(company_id, category, machine_code),
        category=category,
        severity="high" if duration_minutes >= 60 or repeat_count_7d >= 3 else "medium",
        title=f"Recurring {category} downtime on {machine_code}",
        confirmed_finding=(
            f"Recorded {duration_minutes} minutes of {category} ({repeat_count_7d} occurrence(s) in 7 days)."
        ),
        hypotheses=(
            "Possible causes to investigate based on recorded reason codes: preventive maintenance "
            "backlog, spare-part wait, material/tool staging, or operator handover gap.",
        ),
        recommended_actions=(
            f"Review {category} reason codes for {machine_code}.",
            "Prioritise corrective action and track next 3 shifts.",
        ),
        estimated_opportunity_note=(
            "Estimate only (not guaranteed savings): potential recovery requires confirmed "
            "downtime duration and machine rate validation."
        ),
        source_metrics={
            "duration_minutes": duration_minutes,
            "repeat_count_7d": repeat_count_7d,
        },
        metric_value=Decimal(duration_minutes),
        baseline_value=Decimal(thresholds.downtime_minutes_per_shift),
        is_price_sensitive=False,
        machine_code=machine_code,
    )


def detect_price_vs_cost_issue(
    *,
    company_id: str,
    part_code: str,
    selling_price_excl_gst: Decimal,
    saleable_cost_per_piece: Decimal,
    cost_view: str = "direct",
) -> DetectedSignal | None:
    if selling_price_excl_gst >= saleable_cost_per_piece:
        return None
    gap = (saleable_cost_per_piece - selling_price_excl_gst).quantize(Decimal("0.01"))
    return DetectedSignal(
        fingerprint=make_alert_fingerprint(company_id, "price_vs_cost", f"{part_code}:{cost_view}"),
        category="price_vs_cost",
        severity="high",
        title=f"Selling price below {cost_view} manufacturing cost on {part_code}",
        confirmed_finding=(
            f"Selling price {selling_price_excl_gst.quantize(Decimal('0.01'))} is below "
            f"{cost_view} saleable cost {saleable_cost_per_piece.quantize(Decimal('0.01'))} "
            f"(loss gap: {gap}/piece)."
        ),
        hypotheses=(
            "Possible causes to investigate: cycle-time overrun, rejection losses, downtime "
            "allocation, or outdated customer pricing terms.",
        ),
        recommended_actions=(
            "Validate direct and downtime-adjusted cost drivers before pricing review.",
            "Confirm whether GST, material, and tooling inclusions are finalised.",
        ),
        estimated_opportunity_note=(
            "Estimate only (not guaranteed savings): subject to confirmed rates, non-machine "
            "costs, and customer agreement."
        ),
        source_metrics={
            "selling_price_excl_gst": str(selling_price_excl_gst.quantize(Decimal("0.01"))),
            "saleable_cost_per_piece": str(saleable_cost_per_piece.quantize(Decimal("0.01"))),
            "loss_per_piece": str(gap),
        },
        metric_value=gap,
        baseline_value=selling_price_excl_gst,
        is_price_sensitive=True,
        part_code=part_code,
    )
