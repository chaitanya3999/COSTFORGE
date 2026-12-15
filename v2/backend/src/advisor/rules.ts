import crypto from "node:crypto";

import { Dec } from "../costing/decimal.ts";

export interface AlertThresholds {
  cycleVarianceMediumPct: Dec;
  cycleVarianceHighPct: Dec;
  rejectionRatePct: Dec;
  downtimeMinutesPerShift: number;
  breakdownRepeatCount7d: number;
  materialWorseningDeltaPct: Dec;
}

export const DEFAULT_THRESHOLDS: AlertThresholds = {
  cycleVarianceMediumPct: Dec.from("10"),
  cycleVarianceHighPct: Dec.from("20"),
  rejectionRatePct: Dec.from("3"),
  downtimeMinutesPerShift: 30,
  breakdownRepeatCount7d: 2,
  materialWorseningDeltaPct: Dec.from("5"),
};

export interface DetectedSignal {
  fingerprint: string;
  category: "cycle_time" | "machine_comparison" | "breakdown" | "blockage" | "rejection" | "price_vs_cost";
  severity: "high" | "medium" | "low";
  title: string;
  confirmedFinding: string;
  hypotheses: string[];
  recommendedActions: string[];
  estimatedOpportunityNote: string | null;
  sourceMetrics: Record<string, string | number>;
  metricValue: Dec;
  baselineValue: Dec | null;
  isPriceSensitive: boolean;
}

export function makeAlertFingerprint(companyId: string, category: string, entityKey: string): string {
  return crypto
    .createHash("sha256")
    .update(`${companyId}|${category}|${entityKey}`.toLowerCase(), "utf8")
    .digest("hex");
}

export function shouldEmitOrEscalate(
  existingMetric: Dec | null,
  newMetric: Dec,
  materialDeltaPct: Dec = DEFAULT_THRESHOLDS.materialWorseningDeltaPct,
): "new" | "worsening" | "suppress" {
  if (existingMetric === null) return "new";
  if (existingMetric.isZero()) return newMetric.gt(Dec.ZERO) ? "worsening" : "suppress";
  const pctChange = newMetric.sub(existingMetric).div(existingMetric.abs()).mul(Dec.HUNDRED);
  return pctChange.gte(materialDeltaPct) ? "worsening" : "suppress";
}

export function detectCycleTimeIssue(params: {
  companyId: string;
  partCode: string;
  setupCode: string;
  machineCode: string;
  standardCycleSec: Dec;
  actualCycleSec: Dec;
  thresholds?: AlertThresholds;
}): DetectedSignal | null {
  const th = params.thresholds ?? DEFAULT_THRESHOLDS;
  if (params.standardCycleSec.lte(Dec.ZERO)) return null;
  const varPct = params.actualCycleSec
    .sub(params.standardCycleSec)
    .div(params.standardCycleSec)
    .mul(Dec.HUNDRED);
  if (varPct.lt(th.cycleVarianceMediumPct)) return null;

  const varFixed = varPct.toFixed(2);
  return {
    fingerprint: makeAlertFingerprint(
      params.companyId,
      "cycle_time",
      `${params.partCode}:${params.setupCode}:${params.machineCode}`,
    ),
    category: "cycle_time",
    severity: varPct.gte(th.cycleVarianceHighPct) ? "high" : "medium",
    title: `Cycle time above standard on ${params.partCode} (${params.setupCode} / ${params.machineCode})`,
    confirmedFinding: `Actual productive cycle time is ${params.actualCycleSec.toFixed(2)} s against a ${params.standardCycleSec.toFixed(2)} s standard (+${varFixed}%).`,
    hypotheses: [
      "Possible causes to investigate (only where supported by recorded evidence): tool wear, program/offset changes, fixture condition, or material waiting.",
    ],
    recommendedActions: [
      "Validate productive-time records for this run.",
      "Review program, tool condition, offsets, and fixture.",
      "Compare this part/setup across other eligible machines.",
    ],
    estimatedOpportunityNote:
      "Estimate only (not guaranteed savings): quantify from validated productive-time records and rate.",
    sourceMetrics: {
      standard_cycle_sec: params.standardCycleSec.toFixed(2),
      actual_cycle_sec: params.actualCycleSec.toFixed(2),
      variance_pct: varFixed,
    },
    metricValue: Dec.from(varFixed),
    baselineValue: params.standardCycleSec,
    isPriceSensitive: false,
  };
}
