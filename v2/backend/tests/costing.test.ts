import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Dec, assertNoFloat, sumDec } from "../src/costing/decimal.ts";
import {
  aggregatePartProfitability,
  calculateMachineUtilisation,
  deriveElapsedSeconds,
  normalizePriceExclGst,
  resolveCycleStandard,
  runCostingBatch,
} from "../src/costing/engine.ts";
import {
  DEFAULT_COSTING_SETTINGS,
  type CycleStandardRecord,
  type DowntimeRecord,
  type MachineRateRecord,
  type RoutingOperationInput,
  type RunInput,
} from "../src/costing/types.ts";

const DAY = "2026-12-14";
const OPS: RoutingOperationInput[] = [
  { id: "op-cnc", partId: "part-1", sequence: 1, setupCode: "CNC-S1" },
  { id: "op-vmc", partId: "part-1", sequence: 2, setupCode: "VMC-S1" },
];
const RATES: MachineRateRecord[] = [
  { id: "r-cnc", machineId: "m-cnc", hourlyRate: Dec.from("600"), effectiveFrom: "2026-01-01", effectiveTo: null, includesDowntimeAllowance: false },
  { id: "r-vmc", machineId: "m-vmc", hourlyRate: Dec.from("480"), effectiveFrom: "2026-01-01", effectiveTo: null, includesDowntimeAllowance: false },
];
const STDS: CycleStandardRecord[] = [
  { id: "s-cnc", routingOperationId: "op-cnc", machineId: null, standardCycleSeconds: 60, revision: 1, effectiveFrom: "2026-01-01", effectiveTo: null },
  { id: "s-vmc", routingOperationId: "op-vmc", machineId: null, standardCycleSeconds: 90, revision: 1, effectiveFrom: "2026-01-01", effectiveTo: null },
];

describe("CostForge v2 Pure BigInt/Decimal Costing Engine", () => {
  it("passes the golden two-setup test vector (PDF p. 3)", () => {
    const runs: RunInput[] = [
      { entryId: "e-cnc", productionDate: DAY, shiftId: "sh-a", machineId: "m-cnc", partId: "part-1", routingOperationId: "op-cnc", elapsedSeconds: 72, productiveSeconds: 72, totalProducedQty: 1, acceptedQty: 1, rejectedQty: 0 },
      { entryId: "e-vmc", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", partId: "part-1", routingOperationId: "op-vmc", elapsedSeconds: 100, productiveSeconds: 100, totalProducedQty: 1, acceptedQty: 1, rejectedQty: 0 },
    ];
    const { results } = runCostingBatch(runs, [], RATES, STDS);
    const byId = new Map(results.map((r) => [r.entryId, r]));

    assert.equal(byId.get("e-cnc")?.standardCostPerPiece?.toFixed(2), "10.00");
    assert.equal(byId.get("e-vmc")?.standardCostPerPiece?.toFixed(2), "12.00");
    assert.equal(byId.get("e-cnc")?.actualDirectCostPerPiece?.toFixed(2), "12.00");
    assert.equal(byId.get("e-vmc")?.actualDirectCostPerPiece?.toFixed(2), "13.33");
    assert.equal("revenue" in (byId.get("e-cnc") ?? {}), false);

    const summary = aggregatePartProfitability("part-1", OPS, runs, results, Dec.from("24.00"));
    assert.equal(summary.totalStandardCostPerPiece, "22.00");
    assert.equal(summary.saleableCostPerPieceDirect, "25.33");
    assert.equal(summary.profitLossDirect, "-1.33");
    assert.equal(summary.machineCostMarginPctDirect, "-5.56");
  });

  it("handles multi-setup reject flow without double-counting revenue (INV-05)", () => {
    const runs: RunInput[] = [
      { entryId: "s1", productionDate: DAY, shiftId: "sh-a", machineId: "m-cnc", partId: "part-1", routingOperationId: "op-cnc", elapsedSeconds: 7200, productiveSeconds: 7200, totalProducedQty: 100, acceptedQty: 95, rejectedQty: 5 },
      { entryId: "s2", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", partId: "part-1", routingOperationId: "op-vmc", elapsedSeconds: 9500, productiveSeconds: 9500, totalProducedQty: 95, acceptedQty: 90, rejectedQty: 5 },
    ];
    const { results } = runCostingBatch(runs, [], RATES, STDS);
    const summary = aggregatePartProfitability("part-1", OPS, runs, results, Dec.from("24.00"));
    assert.equal(summary.finalAcceptedQty, 90);
    assert.equal(summary.revenue, "2160.00");
    assert.equal(summary.totalBatchCostDirect, "2466.67");
    assert.equal(summary.saleableCostPerPieceDirect, "27.41");
    assert.equal(summary.profitLossDirect, "-306.67");
  });

  it("enforces downtime conservation (INV-01), B-A delta (INV-02), and rate_basis guard (INV-03)", () => {
    const runs: RunInput[] = [
      { entryId: "p1", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", partId: "part-1", routingOperationId: "op-vmc", elapsedSeconds: 7200, productiveSeconds: 7200, totalProducedQty: 60, acceptedQty: 60, rejectedQty: 0 },
      { entryId: "p2", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", partId: "part-1", routingOperationId: "op-vmc", elapsedSeconds: 3600, productiveSeconds: 3600, totalProducedQty: 120, acceptedQty: 120, rejectedQty: 0 },
    ];
    const dts: DowntimeRecord[] = [
      { id: "d1", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", category: "breakdown", durationMinutes: 40, reasonCode: null },
      { id: "d2", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", category: "blockage", durationMinutes: 20, reasonCode: null },
      { id: "d3", productionDate: DAY, shiftId: "sh-a", machineId: "m-vmc", category: "other", durationMinutes: 15, reasonCode: null },
    ];
    const { results, downtimeOutput } = runCostingBatch(runs, dts, RATES, STDS);
    assert.equal(downtimeOutput.totalAllocatableCost.toFixed(2), "480.00");
    assert.equal(downtimeOutput.totalOtherTrackedSeparately.toFixed(2), "120.00");
    assert.equal(
      downtimeOutput.totalAllocatedCost.add(downtimeOutput.totalUnallocatedCost).toFixed(2),
      downtimeOutput.totalAllocatableCost.toFixed(2),
    );
    const sumA = sumDec(results.map((r) => r.batchDirectCost ?? Dec.ZERO));
    const sumB = sumDec(results.map((r) => r.batchTotalCost ?? Dec.ZERO));
    assert.equal(sumB.sub(sumA).toFixed(2), downtimeOutput.totalAllocatedCost.toFixed(2));

    // Double-count guard (INV-03)
    const inclRates: MachineRateRecord[] = [{ ...RATES[1]!, includesDowntimeAllowance: true }];
    const guarded = runCostingBatch(runs, dts, inclRates, STDS);
    assert.equal(guarded.downtimeOutput.totalAllocatedCost.toFixed(2), "0.00");
  });

  it("rejects floating-point numbers (INV-06) and handles rounding modes & unrounded sums (INV-07)", () => {
    assert.throws(() => assertNoFloat(25.33), TypeError);
    assert.throws(() => Dec.from(10.5), TypeError);
    assert.equal(Dec.from("10.005").toFixed(2, "ROUND_HALF_UP"), "10.01");
    assert.equal(Dec.from("10.005").toFixed(2, "ROUND_HALF_EVEN"), "10.00");

    const runs: RunInput[] = [0, 1, 2].map((i) => ({
      entryId: `r-${i}`,
      productionDate: DAY,
      shiftId: "sh-a",
      machineId: "m-vmc",
      partId: "part-1",
      routingOperationId: "op-vmc",
      elapsedSeconds: 100,
      productiveSeconds: 100,
      totalProducedQty: 1,
      acceptedQty: 1,
      rejectedQty: 0,
    }));
    const { results } = runCostingBatch(runs, [], RATES, STDS);
    const summary = aggregatePartProfitability("part-1", [OPS[1]!], runs, results, Dec.from("15.00"));
    assert.equal(summary.totalBatchDirectCost, "40.00");
  });

  it("supports quality/rework options, precedence, GST, overnight shifts & utilisation", () => {
    const run: RunInput = {
      entryId: "rq",
      productionDate: DAY,
      shiftId: "sh-a",
      machineId: "m-cnc",
      partId: "part-1",
      routingOperationId: "op-cnc",
      elapsedSeconds: 7200,
      productiveSeconds: 7200,
      totalProducedQty: 100,
      acceptedQty: 88,
      rejectedQty: 7,
      reworkQty: 5,
      scrapValue: Dec.from("140.00"),
    };
    const sScrap = { ...DEFAULT_COSTING_SETTINGS, qualityCostTreatment: "accepted_only_net_scrap_value" as const };
    const rScrap = runCostingBatch([run], [], RATES, STDS, sScrap);
    assert.equal(
      aggregatePartProfitability("part-1", [OPS[0]!], [run], rScrap.results, Dec.from("20"), sScrap).saleableCostPerPieceDirect,
      "12.05",
    );

    const stds: CycleStandardRecord[] = [
      { id: "def", routingOperationId: "op-vmc", machineId: null, standardCycleSeconds: 90, revision: 1, effectiveFrom: "2026-01-01", effectiveTo: null },
      { id: "ovr", routingOperationId: "op-vmc", machineId: "m-vmc-05", standardCycleSeconds: 75, revision: 1, effectiveFrom: "2026-01-01", effectiveTo: null },
    ];
    assert.equal(resolveCycleStandard(stds, "op-vmc", "m-vmc-05", DAY)?.id, "ovr");
    assert.equal(resolveCycleStandard(stds, "op-vmc", "m-vmc-01", DAY)?.id, "def");
    assert.equal(normalizePriceExclGst(Dec.from("28.32"), "inclusive_of_gst", Dec.from("18")).toFixed(2), "24.00");
    assert.equal(deriveElapsedSeconds("22:00", "06:00"), 28800);
    const u = calculateMachineUtilisation(480, 30, 10800, 3600);
    assert.equal(u.productiveUtilisationPct, "40.00");
    assert.equal(u.downtimeRatePct, "13.33");
  });
});
