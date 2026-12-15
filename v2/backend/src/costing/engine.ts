/**
 * Pure, deterministic, BigInt/Decimal-only costing engine for CostForge v2 (Node.js).
 * Exact 1:1 implementation of docs/analysis/04-costing-specification.md.
 */

import { Dec, sumDec } from "./decimal.ts";
import {
  DEFAULT_COSTING_SETTINGS,
  type CostingSettings,
  type CycleStandardRecord,
  type DataQuality,
  type DowntimeAllocationOutput,
  type DowntimeRecord,
  type MachineRateRecord,
  type MachineUtilisationResult,
  type PartProfitabilitySummary,
  type PriceTaxTreatment,
  type ProductiveTimeMode,
  type ProductiveTimeSource,
  type RoutingOperationInput,
  type RunCostingResult,
  type RunInput,
  type UnallocatedDowntimeLoss,
} from "./types.ts";

export const ENGINE_VERSION = "2.0.0-node";

function isEffective(from: string, to: string | null, onDate: string): boolean {
  return from <= onDate && (to === null || onDate <= to);
}

export function deriveElapsedSeconds(runStartHHMM: string, runEndHHMM: string): number {
  const toSec = (hhmm: string): number => {
    const parts = hhmm.split(":").map(Number);
    return (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  };
  let start = toSec(runStartHHMM);
  let end = toSec(runEndHHMM);
  if (end < start) end += 86400;
  const elapsed = end - start;
  if (elapsed <= 0) throw new Error("elapsed_seconds must be positive");
  return elapsed;
}

export function resolveMachineRate(
  rates: MachineRateRecord[],
  machineId: string,
  onDate: string,
): MachineRateRecord | null {
  const matches = rates
    .filter((r) => r.machineId === machineId && isEffective(r.effectiveFrom, r.effectiveTo, onDate))
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  return matches[0] ?? null;
}

export function resolveCycleStandard(
  standards: CycleStandardRecord[],
  routingOperationId: string,
  machineId: string,
  onDate: string,
): CycleStandardRecord | null {
  const active = standards.filter(
    (s) =>
      s.routingOperationId === routingOperationId &&
      isEffective(s.effectiveFrom, s.effectiveTo, onDate),
  );
  const specific = active
    .filter((s) => s.machineId === machineId)
    .sort((a, b) => b.revision - a.revision || (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  if (specific[0]) return specific[0];

  const defaults = active
    .filter((s) => s.machineId === null)
    .sort((a, b) => b.revision - a.revision || (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  return defaults[0] ?? null;
}

export function normalizePriceExclGst(
  sellingPrice: Dec,
  taxTreatment: PriceTaxTreatment,
  gstRatePct: Dec = Dec.ZERO,
): Dec {
  if (taxTreatment === "exclusive_of_gst") return sellingPrice.quantize(6);
  const divisor = Dec.ONE.add(gstRatePct.div(Dec.HUNDRED));
  return sellingPrice.div(divisor).quantize(6);
}

function resolveProductiveSeconds(
  run: RunInput,
  mode: ProductiveTimeMode,
): { sec: number | null; source: ProductiveTimeSource; quality: DataQuality; notes: string[] } {
  const deductions =
    (run.overlappingBreakSeconds ?? 0) +
    (run.setupChangeoverSeconds ?? 0) +
    (run.proratedDowntimeSeconds ?? 0);

  if (mode === "elapsed_minus_recorded_deductions") {
    return {
      sec: Math.max(0, run.elapsedSeconds - deductions),
      source: "derived_minus_deductions",
      quality: "estimated",
      notes: ["DERIVED_FROM_ELAPSED"],
    };
  }
  if (run.productiveSeconds !== null) {
    return {
      sec: run.productiveSeconds,
      source: "verified_reported",
      quality: "actual",
      notes: [],
    };
  }
  if (mode === "require_verified_else_incomplete") {
    return {
      sec: null,
      source: "missing",
      quality: "incomplete",
      notes: ["MISSING_PRODUCTIVE_TIME"],
    };
  }
  return {
    sec: Math.max(0, run.elapsedSeconds - deductions),
    source: "derived_minus_deductions",
    quality: "estimated",
    notes: ["PRODUCTIVE_TIME_ESTIMATED_FROM_ELAPSED"],
  };
}

export function calculateSetupDirectCost(
  run: RunInput,
  rate: MachineRateRecord | null,
  standard: CycleStandardRecord | null,
  settings: CostingSettings,
): RunCostingResult {
  const pt = resolveProductiveSeconds(run, settings.productiveTimeMode);
  const notes = [...pt.notes];
  let quality = pt.quality;

  const hourlyRate = rate ? rate.hourlyRate : null;
  if (!rate) {
    notes.push("MISSING_MACHINE_RATE");
    quality = "incomplete";
  } else if (rate.includesDowntimeAllowance) {
    notes.push("RATE_INCLUDES_DOWNTIME_ALLOWANCE");
  }

  let stdCycle: Dec | null = null;
  let stdCostPerPc: Dec | null = null;
  if (!standard) {
    notes.push("MISSING_CYCLE_STANDARD");
    if (quality === "actual") quality = "incomplete";
  } else {
    stdCycle = Dec.from(standard.standardCycleSeconds);
    if (hourlyRate) {
      stdCostPerPc = hourlyRate.mul(stdCycle).div(Dec.SECONDS_PER_HOUR).quantize(6);
    }
  }

  if (run.totalProducedQty === 0) {
    notes.push("ZERO_QUANTITY");
    quality = "incomplete";
  }

  let actualCycle: Dec | null = null;
  let cycleVarSec: Dec | null = null;
  let cycleVarPct: Dec | null = null;
  let batchDirect: Dec | null = null;
  let actualDirectPerPc: Dec | null = null;
  let reworkPool = Dec.ZERO;
  const scrapVal = (run.scrapValue ?? Dec.ZERO).quantize(6);

  if (pt.sec !== null && run.totalProducedQty > 0) {
    const prodDec = Dec.from(pt.sec);
    const qtyDec = Dec.from(run.totalProducedQty);
    actualCycle = prodDec.div(qtyDec).quantize(6);

    if (stdCycle && stdCycle.gt(Dec.ZERO)) {
      cycleVarSec = actualCycle.sub(stdCycle).quantize(6);
      cycleVarPct = actualCycle.sub(stdCycle).div(stdCycle).mul(Dec.HUNDRED).quantize(6);
    }

    if (hourlyRate) {
      const prodHours = prodDec.div(Dec.SECONDS_PER_HOUR);
      batchDirect = hourlyRate.mul(prodHours).quantize(6);
      actualDirectPerPc = batchDirect.div(qtyDec).quantize(6);
      if (settings.reworkTreatment === "separate_rework_pool" && (run.reworkQty ?? 0) > 0) {
        reworkPool = batchDirect.mul(Dec.from(run.reworkQty ?? 0)).div(qtyDec).quantize(6);
      }
    }
  }

  return {
    entryId: run.entryId,
    productionDate: run.productionDate,
    shiftId: run.shiftId,
    machineId: run.machineId,
    partId: run.partId,
    routingOperationId: run.routingOperationId,
    engineVersion: ENGINE_VERSION,
    machineRateId: rate?.id ?? null,
    cycleStandardId: standard?.id ?? null,
    hourlyRateUsed: hourlyRate?.quantize(6) ?? null,
    standardCycleSec: stdCycle?.quantize(6) ?? null,
    actualCycleSec: actualCycle,
    cycleVarianceSec: cycleVarSec,
    cycleVariancePct: cycleVarPct,
    standardCostPerPiece: stdCostPerPc,
    actualDirectCostPerPiece: actualDirectPerPc,
    batchDirectCost: batchDirect,
    reworkPoolCost: reworkPool,
    scrapValue: scrapVal,
    productiveSecondsUsed: pt.sec,
    productiveTimeSource: pt.source,
    allocatedBreakdownCost: Dec.ZERO,
    allocatedBlockageCost: Dec.ZERO,
    allocatedOtherCost: Dec.ZERO,
    allocatedDowntimeTotal: Dec.ZERO,
    batchTotalCost: batchDirect,
    dataQuality: quality,
    qualityNotes: notes,
    settingsSnapshot: {
      productive_time_mode: settings.productiveTimeMode,
      quality_cost_treatment: settings.qualityCostTreatment,
      rework_treatment: settings.reworkTreatment,
      downtime_allocation_method: settings.downtimeAllocationMethod,
      other_downtime_policy: settings.otherDowntimePolicy,
      rounding_mode: settings.roundingMode,
    },
  };
}

export function calculateDowntimeAllocation(
  runs: RunInput[],
  directMap: Map<string, RunCostingResult>,
  downtimes: DowntimeRecord[],
  rates: MachineRateRecord[],
  settings: CostingSettings,
): DowntimeAllocationOutput {
  const bucketKey = (d: string, s: string, m: string) => `${d}|${s}|${m}`;
  const runsByBucket = new Map<string, RunInput[]>();
  for (const r of runs) {
    const k = bucketKey(r.productionDate, r.shiftId, r.machineId);
    const list = runsByBucket.get(k) ?? [];
    list.push(r);
    runsByBucket.set(k, list);
  }
  const dtByBucket = new Map<string, DowntimeRecord[]>();
  for (const dt of downtimes) {
    const k = bucketKey(dt.productionDate, dt.shiftId, dt.machineId);
    const list = dtByBucket.get(k) ?? [];
    list.push(dt);
    dtByBucket.set(k, list);
  }

  const perEntry = new Map<string, [Dec, Dec, Dec]>();
  for (const r of runs) perEntry.set(r.entryId, [Dec.ZERO, Dec.ZERO, Dec.ZERO]);

  const unallocatedLosses: UnallocatedDowntimeLoss[] = [];
  let totalAllocatable = Dec.ZERO;
  let totalAllocated = Dec.ZERO;
  let totalUnallocated = Dec.ZERO;
  let totalOtherExcluded = Dec.ZERO;

  for (const [k, dts] of dtByBucket.entries()) {
    const [pDate = "", shiftId = "", machineId = ""] = k.split("|");
    const rate = resolveMachineRate(rates, machineId, pDate);
    if (!rate) continue;

    const bkdnMin = dts.filter((d) => d.category === "breakdown").reduce((s, d) => s + d.durationMinutes, 0);
    const blkMin = dts.filter((d) => d.category === "blockage").reduce((s, d) => s + d.durationMinutes, 0);
    const othMin = dts.filter((d) => d.category === "other").reduce((s, d) => s + d.durationMinutes, 0);

    const bkdnCost = Dec.from(bkdnMin).div(Dec.SIXTY).mul(rate.hourlyRate);
    const blkCost = Dec.from(blkMin).div(Dec.SIXTY).mul(rate.hourlyRate);
    const othRaw = Dec.from(othMin).div(Dec.SIXTY).mul(rate.hourlyRate);

    const othAlloc =
      settings.otherDowntimePolicy === "include_other_in_downtime_allocation" ? othRaw : Dec.ZERO;
    if (othAlloc.isZero()) totalOtherExcluded = totalOtherExcluded.add(othRaw);

    if (rate.includesDowntimeAllowance) continue;

    const bucketAllocatable = bkdnCost.add(blkCost).add(othAlloc);
    if (bucketAllocatable.isZero()) continue;
    totalAllocatable = totalAllocatable.add(bucketAllocatable);

    const bucketRuns = runsByBucket.get(k) ?? [];
    const weights: Array<{ run: RunInput; weight: Dec }> = [];
    for (const r of bucketRuns) {
      if (settings.downtimeAllocationMethod === "quantity_proportional") {
        if (r.totalProducedQty > 0) weights.push({ run: r, weight: Dec.from(r.totalProducedQty) });
      } else {
        const res = directMap.get(r.entryId);
        if (res && res.productiveSecondsUsed !== null && res.productiveSecondsUsed > 0) {
          weights.push({ run: r, weight: Dec.from(res.productiveSecondsUsed) });
        }
      }
    }

    const totalWeight = sumDec(weights.map((w) => w.weight));
    if (totalWeight.isZero()) {
      unallocatedLosses.push({
        productionDate: pDate,
        shiftId,
        machineId,
        breakdownCost: bkdnCost.quantize(6),
        blockageCost: blkCost.quantize(6),
        otherCost: othAlloc.quantize(6),
        totalUnallocatedCost: bucketAllocatable.quantize(6),
        trackedOtherExcludedCost: othAlloc.isZero() ? othRaw.quantize(6) : Dec.ZERO,
        reason: "ZERO_ELIGIBLE_PRODUCTIVE_MINUTES",
      });
      totalUnallocated = totalUnallocated.add(bucketAllocatable);
      continue;
    }

    for (const { run, weight } of weights) {
      const ratio = weight.div(totalWeight);
      const ab = bkdnCost.mul(ratio);
      const al = blkCost.mul(ratio);
      const ao = othAlloc.mul(ratio);
      perEntry.set(run.entryId, [ab.quantize(6), al.quantize(6), ao.quantize(6)]);
      totalAllocated = totalAllocated.add(ab).add(al).add(ao);
    }
  }

  return {
    perEntryAllocations: perEntry,
    unallocatedLosses,
    totalAllocatableCost: totalAllocatable.quantize(6),
    totalAllocatedCost: totalAllocated.quantize(6),
    totalUnallocatedCost: totalUnallocated.quantize(6),
    totalOtherTrackedSeparately: totalOtherExcluded.quantize(6),
  };
}

export function runCostingBatch(
  runs: RunInput[],
  downtimes: DowntimeRecord[],
  rates: MachineRateRecord[],
  standards: CycleStandardRecord[],
  settings: CostingSettings = DEFAULT_COSTING_SETTINGS,
): { results: RunCostingResult[]; downtimeOutput: DowntimeAllocationOutput } {
  const directMap = new Map<string, RunCostingResult>();
  for (const run of runs) {
    const rate = resolveMachineRate(rates, run.machineId, run.productionDate);
    const std = resolveCycleStandard(standards, run.routingOperationId, run.machineId, run.productionDate);
    directMap.set(run.entryId, calculateSetupDirectCost(run, rate, std, settings));
  }
  const dtOut = calculateDowntimeAllocation(runs, directMap, downtimes, rates, settings);

  const results: RunCostingResult[] = runs.map((run) => {
    const base = directMap.get(run.entryId)!;
    const [ab, al, ao] = dtOut.perEntryAllocations.get(run.entryId) ?? [Dec.ZERO, Dec.ZERO, Dec.ZERO];
    const totalAlloc = ab.add(al).add(ao).quantize(6);
    const batchTotal = base.batchDirectCost ? base.batchDirectCost.add(totalAlloc).quantize(6) : null;
    return {
      ...base,
      allocatedBreakdownCost: ab,
      allocatedBlockageCost: al,
      allocatedOtherCost: ao,
      allocatedDowntimeTotal: totalAlloc,
      batchTotalCost: batchTotal,
    };
  });
  return { results, downtimeOutput: dtOut };
}

export function aggregatePartProfitability(
  partId: string,
  routingOps: RoutingOperationInput[],
  runs: RunInput[],
  results: RunCostingResult[],
  sellingPriceExclGst: Dec | null,
  settings: CostingSettings = DEFAULT_COSTING_SETTINGS,
): PartProfitabilitySummary {
  const ops = routingOps.filter((o) => o.partId === partId).sort((a, b) => a.sequence - b.sequence);
  const partRuns = runs.filter((r) => r.partId === partId);
  const partRes = results.filter((r) => r.partId === partId);
  const notes: string[] = [];

  const totalDirect = sumDec(partRes.map((r) => r.batchDirectCost ?? Dec.ZERO));
  const totalDt = sumDec(partRes.map((r) => r.allocatedDowntimeTotal));
  const totalRework = sumDec(partRes.map((r) => r.reworkPoolCost));
  const totalScrap = sumDec(partRes.map((r) => r.scrapValue));
  const totalWithDt = totalDirect.add(totalDt);

  let quality: DataQuality = "actual";
  const presentOps = new Set(partRuns.map((r) => r.routingOperationId));
  if (ops.length === 0 || ops.some((o) => !presentOps.has(o.id))) {
    quality = "incomplete";
    notes.push("MISSING_ROUTING_OPERATION_RUNS");
  }
  for (const r of partRes) {
    if (r.dataQuality === "incomplete") quality = "incomplete";
    else if (r.dataQuality === "estimated" && quality === "actual") quality = "estimated";
  }

  const stdByOp = new Map<string, Dec>();
  for (const r of partRes) {
    if (r.standardCostPerPiece && !stdByOp.has(r.routingOperationId)) {
      stdByOp.set(r.routingOperationId, r.standardCostPerPiece);
    }
  }
  const totalStd =
    ops.length > 0 && stdByOp.size === ops.length
      ? sumDec([...stdByOp.values()]).toFixed(settings.unitCostDecimalPlaces, settings.roundingMode)
      : null;

  const finalOp = ops[ops.length - 1];
  const finalRuns = finalOp ? partRuns.filter((r) => r.routingOperationId === finalOp.id) : [];
  const finalAccepted = finalRuns.reduce((s, r) => s + r.acceptedQty, 0);
  const finalProduced = finalRuns.reduce((s, r) => s + r.totalProducedQty, 0);

  const calcUnit = (batch: Dec): Dec | null => {
    let attr = batch;
    if (settings.reworkTreatment === "separate_rework_pool") attr = attr.sub(totalRework);
    if (settings.qualityCostTreatment === "total_produced_basis") {
      return finalProduced > 0 ? attr.div(Dec.from(finalProduced)) : null;
    }
    if (settings.qualityCostTreatment === "accepted_only_net_scrap_value") {
      attr = attr.sub(totalScrap);
    }
    return finalAccepted > 0 ? attr.div(Dec.from(finalAccepted)) : null;
  };

  const unitDirect = calcUnit(totalDirect);
  const unitDt = calcUnit(totalWithDt);
  if (unitDirect === null) {
    notes.push("ZERO_ACCEPTED_QTY");
    quality = "incomplete";
  }

  let revenue: Dec | null = null;
  let profitDirect: Dec | null = null;
  let profitDt: Dec | null = null;
  let marginDirect: Dec | null = null;
  let marginDt: Dec | null = null;

  if (!sellingPriceExclGst) {
    notes.push("MISSING_CUSTOMER_PRICE");
    quality = "incomplete";
  } else if (finalAccepted > 0) {
    revenue = sellingPriceExclGst.mul(Dec.from(finalAccepted));
    let netDirect = totalDirect;
    if (settings.reworkTreatment === "separate_rework_pool") netDirect = netDirect.sub(totalRework);
    if (settings.qualityCostTreatment === "accepted_only_net_scrap_value") {
      netDirect = netDirect.sub(totalScrap);
    }
    const netDt = netDirect.add(totalDt);
    profitDirect = revenue.sub(netDirect);
    profitDt = revenue.sub(netDt);
    if (revenue.gt(Dec.ZERO)) {
      marginDirect = profitDirect.div(revenue).mul(Dec.HUNDRED);
      marginDt = profitDt.div(revenue).mul(Dec.HUNDRED);
    }
  }

  const fmtC = (v: Dec) => v.toFixed(settings.currencyDecimalPlaces, settings.roundingMode);
  const fmtU = (v: Dec) => v.toFixed(settings.unitCostDecimalPlaces, settings.roundingMode);

  return {
    partId,
    totalStandardCostPerPiece: totalStd,
    totalBatchDirectCost: fmtC(totalDirect),
    totalBatchDowntimeAlloc: fmtC(totalDt),
    totalBatchReworkPool: fmtC(totalRework),
    totalBatchScrapValue: fmtC(totalScrap),
    totalBatchCostDirect: fmtC(totalDirect),
    totalBatchCostWithDowntime: fmtC(totalWithDt),
    finalAcceptedQty: finalAccepted,
    saleableCostPerPieceDirect: unitDirect ? fmtU(unitDirect) : null,
    saleableCostPerPieceWithDowntime: unitDt ? fmtU(unitDt) : null,
    sellingPriceExclGst: sellingPriceExclGst ? fmtU(sellingPriceExclGst) : null,
    revenue: revenue ? fmtC(revenue) : null,
    profitLossDirect: profitDirect ? fmtC(profitDirect) : null,
    profitLossWithDowntime: profitDt ? fmtC(profitDt) : null,
    machineCostMarginPctDirect: marginDirect ? marginDirect.toFixed(2, settings.roundingMode) : null,
    machineCostMarginPctWithDowntime: marginDt ? marginDt.toFixed(2, settings.roundingMode) : null,
    dataQuality: quality,
    qualityNotes: [...new Set(notes)],
  };
}

export function calculateMachineUtilisation(
  nominalMinutes: number,
  breakMinutes: number,
  productiveSeconds: number,
  downtimeSeconds: number,
): MachineUtilisationResult {
  const avail = Math.max(0, (nominalMinutes - breakMinutes) * 60);
  if (avail === 0) {
    return {
      shiftAvailableSeconds: 0,
      productiveSeconds,
      downtimeSeconds,
      productiveUtilisationPct: null,
      downtimeRatePct: null,
    };
  }
  const prodPct = Dec.from(productiveSeconds).div(Dec.from(avail)).mul(Dec.HUNDRED).toFixed(2);
  const dtPct = Dec.from(downtimeSeconds).div(Dec.from(avail)).mul(Dec.HUNDRED).toFixed(2);
  return {
    shiftAvailableSeconds: avail,
    productiveSeconds,
    downtimeSeconds,
    productiveUtilisationPct: prodPct,
    downtimeRatePct: dtPct,
  };
}
