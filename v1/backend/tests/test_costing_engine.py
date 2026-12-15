"""Unit tests for the pure Decimal costing engine (Phase 1).

Covers the Golden Test Vector (PDF p. 3), every configurable option in
docs/analysis/04-costing-specification.md, and all mandatory invariants (INV-01..INV-08).
Uses stdlib unittest so it runs both standalone and under pytest.
"""

from __future__ import annotations

import sys
import unittest
from datetime import date, time
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.costing import (
    CostingSettings,
    CycleStandardRecord,
    DataQuality,
    DowntimeAllocationMethod,
    DowntimeCategory,
    DowntimeRecord,
    MachineRateRecord,
    OtherDowntimePolicy,
    PriceTaxTreatment,
    ProductiveTimeMode,
    ProductiveTimeSource,
    QualityCostTreatment,
    ReworkTreatment,
    RoundingMode,
    RoutingOperationInput,
    RunInput,
    aggregate_part_profitability,
    calculate_machine_utilisation,
    derive_elapsed_seconds,
    normalize_price_excl_gst,
    quantize_currency,
    quantize_unit_cost,
    require_decimal,
    resolve_cycle_standard,
    run_costing_batch,
)


def _d(val: str) -> Decimal:
    return Decimal(val)


class TestCostingEngine(unittest.TestCase):
    def setUp(self) -> None:
        self.day = date(2026, 12, 14)
        self.ops = [
            RoutingOperationInput(id="op-cnc", part_id="part-1", sequence=1, setup_code="CNC-S1"),
            RoutingOperationInput(id="op-vmc", part_id="part-1", sequence=2, setup_code="VMC-S1"),
        ]
        self.rates = [
            MachineRateRecord(
                id="rate-cnc",
                machine_id="m-cnc",
                hourly_rate=_d("600"),
                effective_from=date(2026, 1, 1),
            ),
            MachineRateRecord(
                id="rate-vmc",
                machine_id="m-vmc",
                hourly_rate=_d("480"),
                effective_from=date(2026, 1, 1),
            ),
        ]
        self.standards = [
            CycleStandardRecord(
                id="std-cnc",
                routing_operation_id="op-cnc",
                standard_cycle_seconds=60,
                effective_from=date(2026, 1, 1),
            ),
            CycleStandardRecord(
                id="std-vmc",
                routing_operation_id="op-vmc",
                standard_cycle_seconds=90,
                effective_from=date(2026, 1, 1),
            ),
        ]

    # ── 1. Golden Test Vector (PDF p. 3) ──────────────────────────────────
    def test_golden_two_setup(self) -> None:
        runs = [
            RunInput(
                entry_id="r-cnc",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-cnc",
                part_id="part-1",
                routing_operation_id="op-cnc",
                elapsed_seconds=72,
                productive_seconds=72,
                total_produced_qty=1,
                accepted_qty=1,
                rejected_qty=0,
            ),
            RunInput(
                entry_id="r-vmc",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=100,
                productive_seconds=100,
                total_produced_qty=1,
                accepted_qty=1,
                rejected_qty=0,
            ),
        ]
        results, _ = run_costing_batch(runs, [], self.rates, self.standards)
        by_id = {r.entry_id: r for r in results}

        self.assertEqual(quantize_unit_cost(by_id["r-cnc"].standard_cost_per_piece), _d("10.00"))
        self.assertEqual(quantize_unit_cost(by_id["r-vmc"].standard_cost_per_piece), _d("12.00"))
        self.assertEqual(quantize_unit_cost(by_id["r-cnc"].actual_direct_cost_per_piece), _d("12.00"))
        self.assertEqual(quantize_unit_cost(by_id["r-vmc"].actual_direct_cost_per_piece), _d("13.33"))
        self.assertEqual(by_id["r-cnc"].cycle_variance_sec, _d("12.000000"))
        self.assertEqual(by_id["r-cnc"].cycle_variance_pct, _d("20.000000"))
        self.assertEqual(by_id["r-cnc"].data_quality, DataQuality.ACTUAL)
        # Ensure settings snapshot is recorded
        self.assertEqual(
            by_id["r-cnc"].settings_snapshot["quality_cost_treatment"],
            "accepted_only_no_scrap_credit",
        )
        # Ensure per-entry result has NO revenue/profit/margin attributes (INV-05)
        self.assertFalse(hasattr(by_id["r-cnc"], "revenue"))
        self.assertFalse(hasattr(by_id["r-cnc"], "profit_loss"))

        summary = aggregate_part_profitability(
            "part-1", self.ops, runs, results, selling_price_excl_gst=_d("24.00")
        )
        self.assertEqual(summary.total_standard_cost_per_piece, _d("22.00"))
        self.assertEqual(summary.saleable_cost_per_piece_direct, _d("25.33"))
        self.assertEqual(summary.profit_loss_direct, _d("-1.33"))
        self.assertEqual(summary.machine_cost_margin_pct_direct, _d("-5.56"))
        self.assertEqual(summary.data_quality, DataQuality.ACTUAL)

    # ── 2. Multi-setup reject flow & INV-05 (no double-counted revenue) ───
    def test_multi_setup_reject_flow_inv05(self) -> None:
        runs = [
            RunInput(
                entry_id="r-s1",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-cnc",
                part_id="part-1",
                routing_operation_id="op-cnc",
                elapsed_seconds=7200,
                productive_seconds=7200,
                total_produced_qty=100,
                accepted_qty=95,
                rejected_qty=5,
            ),
            RunInput(
                entry_id="r-s2",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=9500,
                productive_seconds=9500,
                total_produced_qty=95,
                accepted_qty=90,
                rejected_qty=5,
            ),
        ]
        results, _ = run_costing_batch(runs, [], self.rates, self.standards)
        summary = aggregate_part_profitability(
            "part-1", self.ops, runs, results, selling_price_excl_gst=_d("24.00")
        )
        self.assertEqual(summary.final_accepted_qty, 90)
        self.assertEqual(summary.revenue, _d("2160.00"))
        self.assertEqual(summary.total_batch_cost_direct, _d("2466.67"))
        self.assertEqual(summary.saleable_cost_per_piece_direct, _d("27.41"))
        self.assertEqual(summary.profit_loss_direct, _d("-306.67"))

    # ── 3. Quality & Rework treatments ────────────────────────────────────
    def test_quality_and_rework_treatments(self) -> None:
        ops = [self.ops[0]]
        run = RunInput(
            entry_id="r-q",
            production_date=self.day,
            shift_id="sh-a",
            machine_id="m-cnc",
            part_id="part-1",
            routing_operation_id="op-cnc",
            elapsed_seconds=7200,
            productive_seconds=7200,
            total_produced_qty=100,
            accepted_qty=88,
            rejected_qty=7,
            rework_qty=5,
            scrap_value=_d("140.00"),
        )
        # accepted_only_no_scrap_credit -> 1200/88 = 13.64
        s_default = CostingSettings(
            quality_cost_treatment=QualityCostTreatment.ACCEPTED_ONLY_NO_SCRAP_CREDIT
        )
        res, _ = run_costing_batch([run], [], self.rates, self.standards, s_default)
        sum_def = aggregate_part_profitability("part-1", ops, [run], res, _d("20"), s_default)
        self.assertEqual(sum_def.saleable_cost_per_piece_direct, _d("13.64"))

        # accepted_only_net_scrap_value -> (1200-140)/88 = 12.05
        s_scrap = CostingSettings(
            quality_cost_treatment=QualityCostTreatment.ACCEPTED_ONLY_NET_SCRAP_VALUE
        )
        res, _ = run_costing_batch([run], [], self.rates, self.standards, s_scrap)
        sum_scrap = aggregate_part_profitability("part-1", ops, [run], res, _d("20"), s_scrap)
        self.assertEqual(sum_scrap.saleable_cost_per_piece_direct, _d("12.05"))

        # total_produced_basis -> 1200/100 = 12.00
        s_tot = CostingSettings(quality_cost_treatment=QualityCostTreatment.TOTAL_PRODUCED_BASIS)
        res, _ = run_costing_batch([run], [], self.rates, self.standards, s_tot)
        sum_tot = aggregate_part_profitability("part-1", ops, [run], res, _d("20"), s_tot)
        self.assertEqual(sum_tot.saleable_cost_per_piece_direct, _d("12.00"))

        # separate_rework_pool -> rework_pool = 60, (1200-60)/88 = 12.95
        s_rw = CostingSettings(rework_treatment=ReworkTreatment.SEPARATE_REWORK_POOL)
        res, _ = run_costing_batch([run], [], self.rates, self.standards, s_rw)
        sum_rw = aggregate_part_profitability("part-1", ops, [run], res, _d("20"), s_rw)
        self.assertEqual(sum_rw.total_batch_rework_pool, _d("60.00"))
        self.assertEqual(sum_rw.saleable_cost_per_piece_direct, _d("12.95"))

    # ── 4. Productive-time modes (elapsed != productive) ──────────────────
    def test_productive_time_modes(self) -> None:
        run = RunInput(
            entry_id="r-pt",
            production_date=self.day,
            shift_id="sh-a",
            machine_id="m-cnc",
            part_id="part-1",
            routing_operation_id="op-cnc",
            elapsed_seconds=14400,
            productive_seconds=None,
            overlapping_break_seconds=1800,
            setup_changeover_seconds=900,
            prorated_downtime_seconds=900,
            total_produced_qty=100,
            accepted_qty=100,
            rejected_qty=0,
        )
        # require_verified_else_estimated -> 10800s, ESTIMATED
        res, _ = run_costing_batch(
            [run],
            [],
            self.rates,
            self.standards,
            CostingSettings(productive_time_mode=ProductiveTimeMode.REQUIRE_VERIFIED_ELSE_ESTIMATED),
        )
        self.assertEqual(res[0].productive_seconds_used, 10800)
        self.assertEqual(res[0].productive_time_source, ProductiveTimeSource.DERIVED_MINUS_DEDUCTIONS)
        self.assertEqual(res[0].data_quality, DataQuality.ESTIMATED)

        # require_verified_else_incomplete -> None, INCOMPLETE
        res, _ = run_costing_batch(
            [run],
            [],
            self.rates,
            self.standards,
            CostingSettings(
                productive_time_mode=ProductiveTimeMode.REQUIRE_VERIFIED_ELSE_INCOMPLETE
            ),
        )
        self.assertIsNone(res[0].productive_seconds_used)
        self.assertIsNone(res[0].actual_cycle_sec)
        self.assertEqual(res[0].data_quality, DataQuality.INCOMPLETE)
        self.assertIn("MISSING_PRODUCTIVE_TIME", res[0].quality_notes)

        # elapsed_minus_recorded_deductions always overrides reported value as ESTIMATED
        run_with_verified = RunInput(
            entry_id="r-pt2",
            production_date=self.day,
            shift_id="sh-a",
            machine_id="m-cnc",
            part_id="part-1",
            routing_operation_id="op-cnc",
            elapsed_seconds=14400,
            productive_seconds=12000,
            overlapping_break_seconds=1800,
            setup_changeover_seconds=900,
            prorated_downtime_seconds=900,
            total_produced_qty=100,
            accepted_qty=100,
            rejected_qty=0,
        )
        res, _ = run_costing_batch(
            [run_with_verified],
            [],
            self.rates,
            self.standards,
            CostingSettings(
                productive_time_mode=ProductiveTimeMode.ELAPSED_MINUS_RECORDED_DEDUCTIONS
            ),
        )
        self.assertEqual(res[0].productive_seconds_used, 10800)
        self.assertEqual(res[0].data_quality, DataQuality.ESTIMATED)

    # ── 5. Downtime allocation, "other", unallocated & INV-01..04, INV-08 ─
    def test_downtime_split_other_and_invariants(self) -> None:
        runs = [
            RunInput(
                entry_id="p100",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=7200,
                productive_seconds=7200,  # 120 min
                total_produced_qty=60,
                accepted_qty=60,
                rejected_qty=0,
            ),
            RunInput(
                entry_id="p200",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=3600,
                productive_seconds=3600,  # 60 min
                total_produced_qty=120,
                accepted_qty=120,
                rejected_qty=0,
            ),
        ]
        downtimes = [
            DowntimeRecord("d1", self.day, "sh-a", "m-vmc", DowntimeCategory.BREAKDOWN, 40),
            DowntimeRecord("d2", self.day, "sh-a", "m-vmc", DowntimeCategory.BLOCKAGE, 20),
            DowntimeRecord("d3", self.day, "sh-a", "m-vmc", DowntimeCategory.OTHER, 15),
        ]
        # Default: exclude OTHER -> allocatable 480.00, other tracked separately 120.00
        res, dt_out = run_costing_batch(runs, downtimes, self.rates, self.standards)
        by_id = {r.entry_id: r for r in res}
        self.assertEqual(dt_out.total_allocatable_cost, _d("480.000000"))
        self.assertEqual(dt_out.total_other_tracked_separately, _d("120.000000"))
        # INV-01: allocated + unallocated == total_allocatable
        self.assertEqual(
            dt_out.total_allocated_cost + dt_out.total_unallocated_cost,
            dt_out.total_allocatable_cost,
        )
        self.assertEqual(quantize_currency(by_id["p100"].allocated_downtime_total), _d("320.00"))
        self.assertEqual(quantize_currency(by_id["p200"].allocated_downtime_total), _d("160.00"))

        # INV-02: B - A == allocated downtime only
        sum_a = sum((r.batch_direct_cost for r in res if r.batch_direct_cost), _d("0"))
        sum_b = sum((r.batch_total_cost for r in res if r.batch_total_cost), _d("0"))
        self.assertEqual(sum_b - sum_a, dt_out.total_allocated_cost)

        # INV-04: standard cycle unchanged by downtime
        self.assertEqual(by_id["p100"].standard_cycle_sec, _d("90.000000"))
        self.assertEqual(quantize_unit_cost(by_id["p100"].standard_cost_per_piece), _d("12.00"))

        # INCLUDE_IN_ALLOCATION -> 600.00
        res_inc, dt_inc = run_costing_batch(
            runs,
            downtimes,
            self.rates,
            self.standards,
            CostingSettings(other_downtime_policy=OtherDowntimePolicy.INCLUDE_IN_ALLOCATION),
        )
        self.assertEqual(dt_inc.total_allocatable_cost, _d("600.000000"))
        self.assertEqual(dt_inc.total_other_tracked_separately, _d("0.000000"))
        self.assertEqual(
            dt_inc.total_allocated_cost + dt_inc.total_unallocated_cost,
            dt_inc.total_allocatable_cost,
        )

        # QUANTITY_PROPORTIONAL -> p100 gets 160, p200 gets 320
        res_qty, _ = run_costing_batch(
            runs,
            downtimes,
            self.rates,
            self.standards,
            CostingSettings(downtime_allocation_method=DowntimeAllocationMethod.QUANTITY_PROPORTIONAL),
        )
        by_id_qty = {r.entry_id: r for r in res_qty}
        self.assertEqual(quantize_currency(by_id_qty["p100"].allocated_downtime_total), _d("160.00"))
        self.assertEqual(quantize_currency(by_id_qty["p200"].allocated_downtime_total), _d("320.00"))

    def test_unallocated_downtime_and_anti_dump_inv08(self) -> None:
        # Downtime on Shift A with zero runs; run on Shift B must NOT absorb Shift A's downtime
        runs = [
            RunInput(
                entry_id="shb-run",
                production_date=self.day,
                shift_id="sh-b",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=3600,
                productive_seconds=3600,
                total_produced_qty=40,
                accepted_qty=40,
                rejected_qty=0,
            )
        ]
        downtimes = [
            DowntimeRecord("d-sha", self.day, "sh-a", "m-vmc", DowntimeCategory.BREAKDOWN, 60)
        ]
        res, dt_out = run_costing_batch(runs, downtimes, self.rates, self.standards)
        self.assertEqual(res[0].allocated_downtime_total, _d("0.000000"))
        self.assertEqual(dt_out.total_unallocated_cost, _d("480.000000"))
        self.assertEqual(len(dt_out.unallocated_losses), 1)
        self.assertEqual(
            dt_out.total_allocated_cost + dt_out.total_unallocated_cost,
            dt_out.total_allocatable_cost,
        )

    def test_rate_includes_downtime_guard_inv03(self) -> None:
        rates_incl = [
            MachineRateRecord(
                id="rate-vmc-incl",
                machine_id="m-vmc",
                hourly_rate=_d("520"),
                effective_from=date(2026, 1, 1),
                includes_downtime_allowance=True,
            )
        ]
        runs = [
            RunInput(
                entry_id="r1",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=3600,
                productive_seconds=3600,
                total_produced_qty=40,
                accepted_qty=40,
                rejected_qty=0,
            )
        ]
        downtimes = [
            DowntimeRecord("d1", self.day, "sh-a", "m-vmc", DowntimeCategory.BREAKDOWN, 60)
        ]
        res, dt_out = run_costing_batch(runs, downtimes, rates_incl, self.standards)
        self.assertEqual(res[0].allocated_downtime_total, _d("0.000000"))
        self.assertEqual(res[0].batch_total_cost, res[0].batch_direct_cost)
        self.assertEqual(dt_out.total_allocated_cost, _d("0.000000"))
        self.assertIn("RATE_INCLUDES_DOWNTIME_ALLOWANCE", res[0].quality_notes)

    # ── 6. Decimal-only (INV-06) & Unrounded batch total (INV-07) ─────────
    def test_float_rejected_inv06(self) -> None:
        with self.assertRaises(TypeError):
            require_decimal(25.33)  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            require_decimal(True)  # type: ignore[arg-type]

    def test_unrounded_batch_totals_and_rounding_modes_inv07(self) -> None:
        self.assertEqual(
            quantize_currency(_d("10.005"), rounding_mode=RoundingMode.HALF_UP), _d("10.01")
        )
        self.assertEqual(
            quantize_currency(_d("10.005"), rounding_mode=RoundingMode.HALF_EVEN), _d("10.00")
        )
        # 3 runs of 100s on VMC (480/h) => 3 * 13.333333 = 40.00 (NOT 39.99)
        runs = [
            RunInput(
                entry_id=f"r-{i}",
                production_date=self.day,
                shift_id="sh-a",
                machine_id="m-vmc",
                part_id="part-1",
                routing_operation_id="op-vmc",
                elapsed_seconds=100,
                productive_seconds=100,
                total_produced_qty=1,
                accepted_qty=1,
                rejected_qty=0,
            )
            for i in range(3)
        ]
        res, _ = run_costing_batch(runs, [], self.rates, self.standards)
        summary = aggregate_part_profitability(
            "part-1", [self.ops[1]], runs, res, selling_price_excl_gst=_d("15.00")
        )
        self.assertEqual(summary.total_batch_direct_cost, _d("40.00"))

    # ── 7. Standard lookup precedence & mid-period rate change ────────────
    def test_cycle_standard_precedence(self) -> None:
        stds = [
            CycleStandardRecord("s-def", "op-vmc", 90, date(2026, 1, 1), machine_id=None),
            CycleStandardRecord("s-ovr", "op-vmc", 75, date(2026, 1, 1), machine_id="m-vmc-05"),
        ]
        self.assertEqual(
            resolve_cycle_standard(stds, "op-vmc", "m-vmc-05", self.day).id,  # type: ignore[union-attr]
            "s-ovr",
        )
        self.assertEqual(
            resolve_cycle_standard(stds, "op-vmc", "m-vmc-01", self.day).id,  # type: ignore[union-attr]
            "s-def",
        )

    def test_rate_change_mid_period(self) -> None:
        rates = [
            MachineRateRecord("r-old", "m-cnc", _d("600"), date(2026, 1, 1), date(2026, 12, 10)),
            MachineRateRecord("r-new", "m-cnc", _d("720"), date(2026, 12, 11), None),
        ]
        runs = [
            RunInput("old", date(2026, 12, 10), "sh-a", "m-cnc", "part-1", "op-cnc", 60, 1, 1, 0, productive_seconds=60),
            RunInput("new", date(2026, 12, 11), "sh-a", "m-cnc", "part-1", "op-cnc", 60, 1, 1, 0, productive_seconds=60),
        ]
        res, _ = run_costing_batch(runs, [], rates, self.standards)
        by_id = {r.entry_id: r for r in res}
        self.assertEqual(quantize_unit_cost(by_id["old"].actual_direct_cost_per_piece), _d("10.00"))
        self.assertEqual(quantize_unit_cost(by_id["new"].actual_direct_cost_per_piece), _d("12.00"))

    # ── 8. Overnight shift, GST normalization & machine utilisation ───────
    def test_overnight_shift_elapsed(self) -> None:
        self.assertEqual(derive_elapsed_seconds(self.day, time(22, 0), time(6, 0)), 28800)

    def test_gst_normalization(self) -> None:
        self.assertEqual(
            normalize_price_excl_gst(_d("28.32"), PriceTaxTreatment.EXCLUSIVE_OF_GST, _d("18")),
            _d("28.320000"),
        )
        self.assertEqual(
            normalize_price_excl_gst(_d("28.32"), PriceTaxTreatment.INCLUSIVE_OF_GST, _d("18")),
            _d("24.000000"),
        )

    def test_machine_utilisation_formula(self) -> None:
        u = calculate_machine_utilisation(
            nominal_minutes=480,
            break_minutes=30,
            productive_seconds=10800,
            downtime_seconds=3600,
        )
        self.assertEqual(u.shift_available_seconds, 27000)
        self.assertEqual(u.productive_utilisation_pct, _d("40.00"))
        self.assertEqual(u.downtime_rate_pct, _d("13.33"))

    # ── 9. Edge cases: zero qty, zero accepted, missing data ──────────────
    def test_zero_qty_zero_accepted_and_missing_data(self) -> None:
        zero_run = RunInput("z1", self.day, "sh-a", "m-cnc", "part-1", "op-cnc", 600, 0, 0, 0, productive_seconds=600)
        res, _ = run_costing_batch([zero_run], [], self.rates, self.standards)
        self.assertIsNone(res[0].actual_cycle_sec)
        self.assertEqual(res[0].data_quality, DataQuality.INCOMPLETE)
        self.assertIn("ZERO_QUANTITY", res[0].quality_notes)

        rej_all = RunInput("z2", self.day, "sh-a", "m-cnc", "part-1", "op-cnc", 600, 10, 0, 10, productive_seconds=600)
        res2, _ = run_costing_batch([rej_all], [], self.rates, self.standards)
        summary = aggregate_part_profitability("part-1", [self.ops[0]], [rej_all], res2, _d("24"))
        self.assertIsNone(summary.saleable_cost_per_piece_direct)
        self.assertIsNone(summary.revenue)
        self.assertEqual(summary.data_quality, DataQuality.INCOMPLETE)
        self.assertIn("ZERO_ACCEPTED_QTY", summary.quality_notes)

        # Missing rate & standard
        res3, _ = run_costing_batch([rej_all], [], [], [])
        self.assertEqual(res3[0].data_quality, DataQuality.INCOMPLETE)
        self.assertIn("MISSING_MACHINE_RATE", res3[0].quality_notes)
        self.assertIn("MISSING_CYCLE_STANDARD", res3[0].quality_notes)

        # Missing routing op runs flags part incomplete
        res4, _ = run_costing_batch([rej_all], [], self.rates, self.standards)
        summary_partial = aggregate_part_profitability("part-1", self.ops, [rej_all], res4, _d("24"))
        self.assertIn("MISSING_ROUTING_OPERATION_RUNS", summary_partial.quality_notes)


if __name__ == "__main__":
    unittest.main()
