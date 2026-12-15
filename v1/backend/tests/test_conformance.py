"""Shared conformance fixture test for CostForge v1 (consumes docs/conformance/costing-fixtures.json)."""

from __future__ import annotations

import json
import sys
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.costing import (
    CycleStandardRecord,
    MachineRateRecord,
    RoundingMode,
    RoutingOperationInput,
    RunInput,
    aggregate_part_profitability,
    quantize_currency,
    run_costing_batch,
)

FIXTURE_PATH = Path(__file__).resolve().parents[3] / "docs" / "conformance" / "costing-fixtures.json"


class TestSharedConformanceFixtures(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.data = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))

    def test_golden_two_setup_pdf_p3_fixture(self) -> None:
        case = next(c for c in self.data["cases"] if c["name"] == "golden_two_setup_pdf_p3")
        rates = [
            MachineRateRecord(
                id=r["id"],
                machine_id=r["machine_id"],
                hourly_rate=Decimal(r["hourly_rate"]),
                effective_from=date.fromisoformat(r["effective_from"]),
                includes_downtime_allowance=r["includes_downtime_allowance"],
            )
            for r in case["rates"]
        ]
        standards = [
            CycleStandardRecord(
                id=s["id"],
                routing_operation_id=s["routing_operation_id"],
                standard_cycle_seconds=s["standard_cycle_seconds"],
                effective_from=date.fromisoformat(s["effective_from"]),
            )
            for s in case["standards"]
        ]
        runs = [
            RunInput(
                entry_id=r["entry_id"],
                production_date=date.fromisoformat(r["production_date"]),
                shift_id=r["shift_id"],
                machine_id=r["machine_id"],
                part_id=r["part_id"],
                routing_operation_id=r["routing_operation_id"],
                elapsed_seconds=r["elapsed_seconds"],
                productive_seconds=r["productive_seconds"],
                total_produced_qty=r["total_produced_qty"],
                accepted_qty=r["accepted_qty"],
                rejected_qty=r["rejected_qty"],
            )
            for r in case["runs"]
        ]
        ops = [
            RoutingOperationInput("op-cnc", "p-1", 1, "CNC-S1"),
            RoutingOperationInput("op-vmc", "p-1", 2, "VMC-S1"),
        ]
        results, _ = run_costing_batch(runs, [], rates, standards)
        summary = aggregate_part_profitability(
            "p-1", ops, runs, results, Decimal(case["selling_price_excl_gst"])
        )
        exp = case["expected"]
        self.assertEqual(str(summary.total_standard_cost_per_piece), exp["total_standard_cost_per_piece"])
        self.assertEqual(str(summary.saleable_cost_per_piece_direct), exp["saleable_cost_per_piece_direct"])
        self.assertEqual(str(summary.profit_loss_direct), exp["profit_loss_direct"])
        self.assertEqual(str(summary.machine_cost_margin_pct_direct), exp["machine_cost_margin_pct_direct"])

    def test_rounding_modes_10_005_fixture(self) -> None:
        case = next(c for c in self.data["cases"] if c["name"] == "rounding_modes_10_005")
        val = Decimal(case["input"])
        dp = case["decimal_places"]
        self.assertEqual(
            str(quantize_currency(val, decimal_places=dp, rounding_mode=RoundingMode.HALF_UP)),
            case["expected_half_up"],
        )
        self.assertEqual(
            str(quantize_currency(val, decimal_places=dp, rounding_mode=RoundingMode.HALF_EVEN)),
            case["expected_half_even"],
        )


if __name__ == "__main__":
    unittest.main()
