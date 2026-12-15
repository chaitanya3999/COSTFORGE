import type { Dec, RoundingMode } from "./decimal.ts";

export type DataQuality = "actual" | "estimated" | "incomplete";
export type ProductiveTimeMode =
  | "require_verified_else_estimated"
  | "require_verified_else_incomplete"
  | "elapsed_minus_recorded_deductions";
export type ProductiveTimeSource = "verified_reported" | "derived_minus_deductions" | "missing";
export type QualityCostTreatment =
  | "accepted_only_no_scrap_credit"
  | "accepted_only_net_scrap_value"
  | "total_produced_basis";
export type ReworkTreatment = "exclude_from_accepted" | "separate_rework_pool";
export type DowntimeCategory = "breakdown" | "blockage" | "other";
export type OtherDowntimePolicy =
  | "track_separately_exclude_from_allocation"
  | "include_other_in_downtime_allocation";
export type DowntimeAllocationMethod = "proportional_productive_minutes" | "quantity_proportional";
export type PriceTaxTreatment = "exclusive_of_gst" | "inclusive_of_gst";

export interface CostingSettings {
  productiveTimeMode: ProductiveTimeMode;
  qualityCostTreatment: QualityCostTreatment;
  reworkTreatment: ReworkTreatment;
  downtimeAllocationMethod: DowntimeAllocationMethod;
  otherDowntimePolicy: OtherDowntimePolicy;
  priceTaxTreatment: PriceTaxTreatment;
  roundingMode: RoundingMode;
  currencyDecimalPlaces: number;
  unitCostDecimalPlaces: number;
}

export const DEFAULT_COSTING_SETTINGS: CostingSettings = {
  productiveTimeMode: "require_verified_else_estimated",
  qualityCostTreatment: "accepted_only_no_scrap_credit",
  reworkTreatment: "exclude_from_accepted",
  downtimeAllocationMethod: "proportional_productive_minutes",
  otherDowntimePolicy: "track_separately_exclude_from_allocation",
  priceTaxTreatment: "exclusive_of_gst",
  roundingMode: "ROUND_HALF_UP",
  currencyDecimalPlaces: 2,
  unitCostDecimalPlaces: 2,
};

export interface MachineRateRecord {
  id: string;
  machineId: string;
  hourlyRate: Dec;
  effectiveFrom: string; // YYYY-MM-DD
  effectiveTo: string | null;
  includesDowntimeAllowance: boolean;
}

export interface CycleStandardRecord {
  id: string;
  routingOperationId: string;
  machineId: string | null;
  standardCycleSeconds: number;
  revision: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface RoutingOperationInput {
  id: string;
  partId: string;
  sequence: number;
  setupCode: string;
}

export interface RunInput {
  entryId: string;
  productionDate: string; // YYYY-MM-DD
  shiftId: string;
  machineId: string;
  partId: string;
  routingOperationId: string;
  elapsedSeconds: number;
  productiveSeconds: number | null;
  overlappingBreakSeconds?: number;
  setupChangeoverSeconds?: number;
  proratedDowntimeSeconds?: number;
  totalProducedQty: number;
  acceptedQty: number;
  rejectedQty: number;
  reworkQty?: number;
  scrapValue?: Dec;
}

export interface DowntimeRecord {
  id: string;
  productionDate: string;
  shiftId: string;
  machineId: string;
  category: DowntimeCategory;
  durationMinutes: number;
  reasonCode: string | null;
}

export interface RunCostingResult {
  entryId: string;
  productionDate: string;
  shiftId: string;
  machineId: string;
  partId: string;
  routingOperationId: string;
  engineVersion: string;
  machineRateId: string | null;
  cycleStandardId: string | null;
  hourlyRateUsed: Dec | null;
  standardCycleSec: Dec | null;
  actualCycleSec: Dec | null;
  cycleVarianceSec: Dec | null;
  cycleVariancePct: Dec | null;
  standardCostPerPiece: Dec | null;
  actualDirectCostPerPiece: Dec | null;
  batchDirectCost: Dec | null;
  reworkPoolCost: Dec;
  scrapValue: Dec;
  productiveSecondsUsed: number | null;
  productiveTimeSource: ProductiveTimeSource;
  allocatedBreakdownCost: Dec;
  allocatedBlockageCost: Dec;
  allocatedOtherCost: Dec;
  allocatedDowntimeTotal: Dec;
  batchTotalCost: Dec | null;
  dataQuality: DataQuality;
  qualityNotes: string[];
  settingsSnapshot: Record<string, string | number>;
}

export interface UnallocatedDowntimeLoss {
  productionDate: string;
  shiftId: string;
  machineId: string;
  breakdownCost: Dec;
  blockageCost: Dec;
  otherCost: Dec;
  totalUnallocatedCost: Dec;
  trackedOtherExcludedCost: Dec;
  reason: string;
}

export interface DowntimeAllocationOutput {
  perEntryAllocations: Map<string, [Dec, Dec, Dec]>;
  unallocatedLosses: UnallocatedDowntimeLoss[];
  totalAllocatableCost: Dec;
  totalAllocatedCost: Dec;
  totalUnallocatedCost: Dec;
  totalOtherTrackedSeparately: Dec;
}

export interface PartProfitabilitySummary {
  partId: string;
  totalStandardCostPerPiece: string | null;
  totalBatchDirectCost: string;
  totalBatchDowntimeAlloc: string;
  totalBatchReworkPool: string;
  totalBatchScrapValue: string;
  totalBatchCostDirect: string;
  totalBatchCostWithDowntime: string;
  finalAcceptedQty: number;
  saleableCostPerPieceDirect: string | null;
  saleableCostPerPieceWithDowntime: string | null;
  sellingPriceExclGst: string | null;
  revenue: string | null;
  profitLossDirect: string | null;
  profitLossWithDowntime: string | null;
  machineCostMarginPctDirect: string | null;
  machineCostMarginPctWithDowntime: string | null;
  dataQuality: DataQuality;
  qualityNotes: string[];
}

export interface MachineUtilisationResult {
  shiftAvailableSeconds: number;
  productiveSeconds: number;
  downtimeSeconds: number;
  productiveUtilisationPct: string | null;
  downtimeRatePct: string | null;
}
