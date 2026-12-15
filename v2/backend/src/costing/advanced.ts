/**
 * Gate 8 Costing Engine Additions (exact BigInt/Decimal arithmetic, zero floats):
 * - 8a. Yield-chained saleable cost per piece
 * - 8b. Machine-shift capacity reconciliation
 * - 8c. Exact cost waterfall summing to Dashboard A & B totals
 * - 8d. Largest-remainder (Hamilton) allocation for exact rounded shares
 * - 8e. Derived productive-time proration & cross-setup quantity check
 */

import { Dec, sumDec } from "./decimal.ts";

export interface WeightedItem {
  id: string;
  weight: Dec;
}

/** Gate 8d: Largest-remainder allocation so rounded shares sum EXACTLY to rounded total. */
export function allocateLargestRemainder(
  totalAmount: Dec,
  items: WeightedItem[],
  decimalPlaces = 2,
): Map<string, Dec> {
  const result = new Map<string, Dec>();
  if (items.length === 0) return result;

  const scale = 10n ** BigInt(decimalPlaces);
  const totalWeight = sumDec(items.map((i) => i.weight));
  if (totalWeight.isZero()) {
    for (const i of items) result.set(i.id, Dec.ZERO);
    return result;
  }

  const totalUnitsStr = totalAmount.toFixed(decimalPlaces, "ROUND_HALF_UP").replace(".", "");
  const totalUnits = BigInt(totalUnitsStr);

  const floors: Array<{ id: string; units: bigint; rem: bigint }> = [];
  let sumFloor = 0n;
  for (const item of items) {
    // Exact integer division in scaled units
    const numer = totalUnits * item.weight.raw;
    const units = numer / totalWeight.raw;
    const rem = numer % totalWeight.raw;
    floors.push({ id: item.id, units, rem });
    sumFloor += units;
  }

  let leftover = totalUnits - sumFloor;
  const sorted = [...floors].sort((a, b) => {
    if (b.rem > a.rem) return 1;
    if (b.rem < a.rem) return -1;
    return a.id.localeCompare(b.id);
  });

  const sign = leftover >= 0n ? 1n : -1n;
  for (let i = 0; leftover !== 0n && i < sorted.length; i++) {
    sorted[i]!.units += sign;
    leftover -= sign;
  }

  const scaleStr = (s: bigint): string => {
    const neg = s < 0n;
    const abs = neg ? -s : s;
    const whole = abs / scale;
    const frac = (abs % scale).toString().padStart(decimalPlaces, "0");
    return `${neg ? "-" : ""}${whole.toString()}.${frac}`;
  };

  for (const entry of floors) {
    result.set(entry.id, Dec.from(scaleStr(entry.units)));
  }
  return result;
}

export interface RoutingStageMetrics {
  sequence: number;
  setupCode: string;
  batchCost: Dec;
  totalProducedQty: number;
  acceptedQty: number;
}

/** Gate 8a: Yield-chained saleable cost per piece (resilient to period/WIP mismatches). */
export function calculateYieldChainedSaleableCost(stages: RoutingStageMetrics[]): Dec | null {
  if (stages.length === 0) return null;
  const ordered = [...stages].sort((a, b) => a.sequence - b.sequence);
  for (const st of ordered) {
    if (st.totalProducedQty <= 0 || st.acceptedQty <= 0) return null;
  }

  let total = Dec.ZERO;
  for (let i = 0; i < ordered.length; i++) {
    const stage = ordered[i]!;
    const physicalCostPerPc = stage.batchCost.div(Dec.from(stage.totalProducedQty));
    // Cumulative downstream yield Y_{i -> k}
    let cumYield = Dec.ONE;
    for (let j = i; j < ordered.length; j++) {
      const sj = ordered[j]!;
      cumYield = cumYield.mul(Dec.from(sj.acceptedQty).div(Dec.from(sj.totalProducedQty)));
    }
    total = total.add(physicalCostPerPc.div(cumYield));
  }
  return total.quantize(6);
}

/** Gate 8b: Per-machine-shift capacity reconciliation. */
export function calculateCapacityReconciliation(params: {
  availableSeconds: number;
  productiveSeconds: number;
  downtimeSeconds: number;
  setupSeconds: number;
  hourlyRate: Dec;
}) {
  const accounted = params.productiveSeconds + params.downtimeSeconds + params.setupSeconds;
  const unaccountedSeconds = params.availableSeconds - accounted;
  const toMoney = (sec: number) =>
    Dec.from(sec).div(Dec.SECONDS_PER_HOUR).mul(params.hourlyRate).quantize(2);

  return {
    availableCost: toMoney(params.availableSeconds),
    productiveCost: toMoney(params.productiveSeconds),
    downtimeCost: toMoney(params.downtimeSeconds),
    setupCost: toMoney(params.setupSeconds),
    unaccountedCost: toMoney(unaccountedSeconds),
    overReported: unaccountedSeconds < 0,
  };
}

/** Gate 8c & 8f: Exact cost waterfall for Dashboard A and Dashboard B. */
export function calculateCostWaterfall(params: {
  standardBaseCost: Dec;
  productiveDirectCost: Dec;
  allocatedBreakdownCost: Dec;
  allocatedBlockageCost: Dec;
  allocatedOtherCost: Dec;
  unallocatedDowntimeCost: Dec;
}) {
  const cycleTimeVarianceImpact = params.productiveDirectCost.sub(params.standardBaseCost);
  const dashboardATotal = params.standardBaseCost.add(cycleTimeVarianceImpact);
  const dashboardBTotal = dashboardATotal
    .add(params.allocatedBreakdownCost)
    .add(params.allocatedBlockageCost)
    .add(params.allocatedOtherCost)
    .add(params.unallocatedDowntimeCost);

  return {
    standardBaseCost: params.standardBaseCost.toFixed(2),
    cycleTimeVarianceImpact: cycleTimeVarianceImpact.toFixed(2),
    dashboardATotal: dashboardATotal.toFixed(2),
    allocatedBreakdownCost: params.allocatedBreakdownCost.toFixed(2),
    allocatedBlockageCost: params.allocatedBlockageCost.toFixed(2),
    allocatedOtherCost: params.allocatedOtherCost.toFixed(2),
    unallocatedDowntimeCost: params.unallocatedDowntimeCost.toFixed(2),
    dashboardBTotal: dashboardBTotal.toFixed(2),
  };
}

/** Gate 8e: Cross-setup quantity sanity check. */
export function checkCrossSetupQuantities(stages: RoutingStageMetrics[]): string[] {
  const ordered = [...stages].sort((a, b) => a.sequence - b.sequence);
  const warnings: string[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1]!;
    const curr = ordered[i]!;
    if (curr.totalProducedQty > prev.acceptedQty) {
      warnings.push(
        `CROSS_SETUP_QTY_EXCEEDED: ${curr.setupCode} produced (${curr.totalProducedQty}) > ${prev.setupCode} accepted (${prev.acceptedQty})`,
      );
    }
  }
  return warnings;
}

/** Gate 8e: Prorate integer shift deduction seconds across runs via largest-remainder. */
export function prorateDeductionsLargestRemainder(
  totalDeductionSeconds: number,
  runs: Array<{ id: string; elapsedSeconds: number }>,
): Map<string, number> {
  const shares = allocateLargestRemainder(
    Dec.from(totalDeductionSeconds),
    runs.map((r) => ({ id: r.id, weight: Dec.from(r.elapsedSeconds) })),
    0,
  );
  const out = new Map<string, number>();
  for (const [id, dec] of shares.entries()) {
    out.set(id, Number(dec.toFixed(0)));
  }
  return out;
}
