/**
 * Vertical Slice 3 — Costing Recalculation, Run Explainability & Machine Analytics for CostForge v2.
 * Uses the pure BigInt Dec costing engine (zero floats).
 * All routes go through registerRoute() with explicit Zod schemas and ADMIN_ROLES RBAC.
 */

import type { Express } from "express";
import { z } from "zod";

import { writeAuditLog } from "../audit/service.ts";
import {
  ROLE_COMPANY_ADMIN,
  ROLE_SUPER_ADMIN,
  requireAuth,
  requireRoles,
} from "../auth/rbac.ts";
import { Dec, sumDec } from "../costing/decimal.ts";
import { ENGINE_VERSION, normalizePriceExclGst, runCostingBatch } from "../costing/engine.ts";
import {
  DEFAULT_COSTING_SETTINGS,
  type CostingSettings,
  type CycleStandardRecord,
  type DowntimeAllocationMethod,
  type DowntimeCategory,
  type DowntimeRecord,
  type MachineRateRecord,
  type OtherDowntimePolicy,
  type PriceTaxTreatment,
  type ProductiveTimeMode,
  type QualityCostTreatment,
  type ReworkTreatment,
  type RoutingOperationInput,
  type RunInput,
} from "../costing/types.ts";
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1";
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const errSchema = z.object({ detail: z.string() });

const dateRangeSchema = z.object({
  date_from: isoDate.default("2026-12-01"),
  date_to: isoDate.default("2026-12-31"),
});

const recalculateResponseSchema = z.object({
  engine_version: z.string(),
  date_from: z.string(),
  date_to: z.string(),
  runs_processed: z.number().int(),
  downtime_records_processed: z.number().int(),
  unallocated_records_written: z.number().int(),
  total_direct_cost: z.string(),
  total_allocated_downtime_cost: z.string(),
  total_unallocated_downtime_cost: z.string(),
});

function formatPgDate(val: Date | string): string {
  if (typeof val === "string") return val.slice(0, 10);
  const y = val.getFullYear();
  const m = String(val.getMonth() + 1).padStart(2, "0");
  const d = String(val.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Shared full Dashboard A/B builder (real part-level revenue/profit/margin + cycle_bars).
 */
export async function buildFullDashboard(
  view: "A_DIRECT" | "B_DOWNTIME_ALLOCATED",
  companyId: string,
  dateFrom: string,
  dateTo: string,
) {
  return withTenantTransaction(companyId, async (client) => {
    const cRes = await client.query<{
      production_entry_id: string;
      production_date: Date | string;
      part_id: string;
      part_code: string;
      routing_operation_id: string;
      setup_code: string;
      sequence: number;
      accepted_qty: number;
      batch_direct_cost: string | null;
      allocated_breakdown_cost: string;
      allocated_blockage_cost: string;
      allocated_other_cost: string;
      standard_cycle_sec: string | null;
      actual_cycle_sec: string | null;
      cycle_variance_pct: string | null;
      data_quality: string;
      is_stale: boolean;
    }>(
      `SELECT cr.production_entry_id, cr.production_date, cr.part_id, p.code AS part_code,
              cr.routing_operation_id, ro.setup_code, ro.sequence, pe.accepted_qty,
              cr.batch_direct_cost::text, cr.allocated_breakdown_cost::text,
              cr.allocated_blockage_cost::text, cr.allocated_other_cost::text,
              cr.standard_cycle_sec::text, cr.actual_cycle_sec::text,
              cr.cycle_variance_pct::text, cr.data_quality, cr.is_stale
       FROM costing_results cr
       JOIN production_entries pe ON pe.company_id = cr.company_id AND pe.id = cr.production_entry_id
       JOIN parts p ON p.company_id = cr.company_id AND p.id = cr.part_id
       JOIN routing_operations ro ON ro.company_id = cr.company_id AND ro.id = cr.routing_operation_id
       WHERE cr.company_id = $1 AND cr.superseded_at IS NULL
         AND cr.production_date >= $2::date AND cr.production_date <= $3::date
       ORDER BY cr.production_date, p.code, ro.sequence`,
      [companyId, dateFrom, dateTo],
    );

    const unallocRes = await client.query<{ total_unallocated_cost: string }>(
      `SELECT COALESCE(SUM(total_unallocated_cost), 0)::text AS total_unallocated_cost
       FROM unallocated_downtime_losses
       WHERE company_id = $1 AND superseded_at IS NULL
         AND production_date >= $2::date AND production_date <= $3::date`,
      [companyId, dateFrom, dateTo],
    );

    const priceRes = await client.query<{
      part_id: string;
      selling_price: string;
      tax_treatment: string;
      gst_rate_pct: string;
      effective_from: Date | string;
      effective_to: Date | string | null;
    }>(
      `SELECT part_id, selling_price::text, tax_treatment, gst_rate_pct::text, effective_from, effective_to
       FROM customer_prices
       WHERE company_id = $1`,
      [companyId],
    );

    const rows = cRes.rows;
    const includeDt = view === "B_DOWNTIME_ALLOCATED";

    const sumDirect = sumDec(rows.map((r) => (r.batch_direct_cost ? Dec.from(r.batch_direct_cost) : Dec.ZERO)));
    const sumBkdn = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_breakdown_cost))) : Dec.ZERO;
    const sumBlk = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_blockage_cost))) : Dec.ZERO;
    const sumOth = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_other_cost))) : Dec.ZERO;
    const sumMfg = sumDirect.add(sumBkdn).add(sumBlk).add(sumOth);
    const sumUnalloc = Dec.from(unallocRes.rows[0]?.total_unallocated_cost ?? "0");

    // Determine final routing operation sequence per part (INV-05: no double-counting multi-setup revenue)
    const maxSeqByPart = new Map<string, number>();
    for (const r of rows) {
      const prev = maxSeqByPart.get(r.part_id) ?? -1;
      if (r.sequence > prev) maxSeqByPart.set(r.part_id, r.sequence);
    }

    let totalSaleableQty = 0;
    const revenueParts: Dec[] = [];
    for (const r of rows) {
      if (r.sequence !== maxSeqByPart.get(r.part_id)) continue;
      totalSaleableQty += r.accepted_qty;
      const onDate = formatPgDate(r.production_date);
      const match = priceRes.rows
        .filter((p) => {
          if (p.part_id !== r.part_id) return false;
          const from = formatPgDate(p.effective_from);
          const to = p.effective_to ? formatPgDate(p.effective_to) : null;
          return from <= onDate && (to === null || onDate <= to);
        })
        .sort((a, b) => (formatPgDate(a.effective_from) < formatPgDate(b.effective_from) ? 1 : -1))[0];
      if (match) {
        const netPrice = normalizePriceExclGst(
          Dec.from(match.selling_price),
          match.tax_treatment as PriceTaxTreatment,
          Dec.from(match.gst_rate_pct),
        );
        revenueParts.push(netPrice.mul(Dec.from(r.accepted_qty)));
      }
    }

    const sumRevenue = sumDec(revenueParts);
    const profit = sumRevenue.sub(sumMfg);
    const marginPct = sumRevenue.gt(Dec.ZERO) ? profit.div(sumRevenue).mul(Dec.HUNDRED).toFixed(2) : null;

    const dqCounts: Record<string, number> = {};
    for (const r of rows) dqCounts[r.data_quality] = (dqCounts[r.data_quality] ?? 0) + 1;

    // Aggregate cycle bars by (part_code, setup_code)
    const barBuckets = new Map<
      string,
      { part_code: string; setup_code: string; stds: Dec[]; acts: Dec[] }
    >();
    for (const r of rows) {
      if (!r.standard_cycle_sec || !r.actual_cycle_sec) continue;
      const key = `${r.part_code}|${r.setup_code}`;
      const bucket = barBuckets.get(key) ?? {
        part_code: r.part_code,
        setup_code: r.setup_code,
        stds: [],
        acts: [],
      };
      bucket.stds.push(Dec.from(r.standard_cycle_sec));
      bucket.acts.push(Dec.from(r.actual_cycle_sec));
      barBuckets.set(key, bucket);
    }

    const cycleBars = Array.from(barBuckets.values()).map((b) => {
      const avgStd = sumDec(b.stds).div(Dec.from(b.stds.length));
      const avgAct = sumDec(b.acts).div(Dec.from(b.acts.length));
      const varPct = avgStd.gt(Dec.ZERO)
        ? avgAct.sub(avgStd).div(avgStd).mul(Dec.HUNDRED).toFixed(2)
        : null;
      return {
        part_code: b.part_code,
        setup_code: b.setup_code,
        standard_cycle_sec: avgStd.toFixed(2),
        actual_cycle_sec: avgAct.toFixed(2),
        variance_pct: varPct,
      };
    });

    return {
      view,
      date_from: dateFrom,
      date_to: dateTo,
      kpis: {
        production_quantity: totalSaleableQty,
        customer_revenue: sumRevenue.toFixed(2),
        manufacturing_cost: sumMfg.toFixed(2),
        profit_loss: profit.toFixed(2),
        machine_cost_margin_pct: marginPct,
        productive_machine_cost: sumDirect.toFixed(2),
        allocated_breakdown_cost: sumBkdn.toFixed(2),
        allocated_blockage_cost: sumBlk.toFixed(2),
        allocated_other_cost: sumOth.toFixed(2),
        unallocated_downtime_cost: sumUnalloc.toFixed(2),
        data_quality_counts: dqCounts,
      },
      cycle_bars: cycleBars,
      stale_count: rows.filter((r) => r.is_stale).length,
    };
  });
}

export function registerCostingRoutes(app: Express): void {
  // POST /api/v1/costing/recalculate
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/costing/recalculate`,
      summary: "Recompute costing results and downtime allocation for a date range",
      tags: ["costing"],
      roles: ADMIN_ROLES,
      body: dateRangeSchema,
      responses: { "200": recalculateResponseSchema, "400": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const dateFrom = String(req.body.date_from);
          const dateTo = String(req.body.date_to);

          const summary = await withTenantTransaction(cid, async (client) => {
            const setRes = await client.query<{
              productive_time_mode: string;
              quality_cost_treatment: string;
              rework_treatment: string;
              downtime_allocation_method: string;
              other_downtime_policy: string;
              price_tax_treatment: string;
              rounding_mode: string;
              currency_decimal_places: number;
              unit_cost_decimal_places: number;
            }>(
              `SELECT productive_time_mode, quality_cost_treatment, rework_treatment,
                      downtime_allocation_method, other_downtime_policy, price_tax_treatment,
                      rounding_mode, currency_decimal_places, unit_cost_decimal_places
               FROM company_settings WHERE company_id = $1`,
              [cid],
            );
            const s = setRes.rows[0];
            const settings: CostingSettings = s
              ? {
                  productiveTimeMode: s.productive_time_mode as ProductiveTimeMode,
                  qualityCostTreatment: s.quality_cost_treatment as QualityCostTreatment,
                  reworkTreatment: s.rework_treatment as ReworkTreatment,
                  downtimeAllocationMethod: s.downtime_allocation_method as DowntimeAllocationMethod,
                  otherDowntimePolicy: s.other_downtime_policy as OtherDowntimePolicy,
                  priceTaxTreatment: s.price_tax_treatment as PriceTaxTreatment,
                  roundingMode: (s.rounding_mode === "ROUND_HALF_EVEN" ? "ROUND_HALF_EVEN" : "ROUND_HALF_UP"),
                  currencyDecimalPlaces: s.currency_decimal_places,
                  unitCostDecimalPlaces: s.unit_cost_decimal_places,
                }
              : DEFAULT_COSTING_SETTINGS;

            const ratesRes = await client.query<{
              id: string;
              machine_id: string;
              hourly_rate: string;
              effective_from: Date | string;
              effective_to: Date | string | null;
              includes_downtime_allowance: boolean;
            }>(
              `SELECT id, machine_id, hourly_rate::text, effective_from, effective_to, includes_downtime_allowance
               FROM machine_rates WHERE company_id = $1`,
              [cid],
            );
            const rates: MachineRateRecord[] = ratesRes.rows.map((r) => ({
              id: r.id,
              machineId: r.machine_id,
              hourlyRate: Dec.from(r.hourly_rate),
              effectiveFrom: formatPgDate(r.effective_from),
              effectiveTo: r.effective_to ? formatPgDate(r.effective_to) : null,
              includesDowntimeAllowance: r.includes_downtime_allowance,
            }));

            const stdRes = await client.query<{
              id: string;
              routing_operation_id: string;
              machine_id: string | null;
              standard_cycle_seconds: number;
              revision: number;
              effective_from: Date | string;
              effective_to: Date | string | null;
            }>(
              `SELECT id, routing_operation_id, machine_id, standard_cycle_seconds, revision, effective_from, effective_to
               FROM cycle_time_standards WHERE company_id = $1`,
              [cid],
            );
            const standards: CycleStandardRecord[] = stdRes.rows.map((r) => ({
              id: r.id,
              routingOperationId: r.routing_operation_id,
              machineId: r.machine_id,
              standardCycleSeconds: r.standard_cycle_seconds,
              revision: r.revision,
              effectiveFrom: formatPgDate(r.effective_from),
              effectiveTo: r.effective_to ? formatPgDate(r.effective_to) : null,
            }));

            const roRes = await client.query<{
              id: string;
              part_id: string;
              sequence: number;
              setup_code: string;
            }>(
              `SELECT id, part_id, sequence, setup_code FROM routing_operations
               WHERE company_id = $1 AND deleted_at IS NULL`,
              [cid],
            );
            const routings: RoutingOperationInput[] = roRes.rows.map((r) => ({
              id: r.id,
              partId: r.part_id,
              sequence: r.sequence,
              setupCode: r.setup_code,
            }));
            void routings;

            const peRes = await client.query<{
              id: string;
              production_date: Date | string;
              shift_id: string;
              machine_id: string;
              part_id: string;
              routing_operation_id: string;
              elapsed_seconds: number;
              productive_seconds: number | null;
              setup_changeover_seconds: number | null;
              total_produced_qty: number;
              accepted_qty: number;
              rejected_qty: number;
              rework_qty: number;
              scrap_value: string;
            }>(
              `SELECT id, production_date, shift_id, machine_id, part_id, routing_operation_id,
                      elapsed_seconds, productive_seconds, setup_changeover_seconds,
                      total_produced_qty, accepted_qty, rejected_qty, rework_qty, scrap_value::text
               FROM production_entries
               WHERE company_id = $1 AND voided_at IS NULL
                 AND production_date >= $2::date AND production_date <= $3::date`,
              [cid, dateFrom, dateTo],
            );
            const runs: RunInput[] = peRes.rows.map((r) => ({
              entryId: r.id,
              productionDate: formatPgDate(r.production_date),
              shiftId: r.shift_id,
              machineId: r.machine_id,
              partId: r.part_id,
              routingOperationId: r.routing_operation_id,
              elapsedSeconds: r.elapsed_seconds,
              productiveSeconds: r.productive_seconds,
              setupChangeoverSeconds: r.setup_changeover_seconds ?? 0,
              totalProducedQty: r.total_produced_qty,
              acceptedQty: r.accepted_qty,
              rejectedQty: r.rejected_qty,
              reworkQty: r.rework_qty,
              scrapValue: Dec.from(r.scrap_value),
            }));

            const dtRes = await client.query<{
              id: string;
              production_date: Date | string;
              shift_id: string;
              machine_id: string;
              category: string;
              duration_minutes: number;
              reason_code: string | null;
            }>(
              `SELECT id, production_date, shift_id, machine_id, category, duration_minutes, reason_code
               FROM downtime_entries
               WHERE company_id = $1 AND voided_at IS NULL
                 AND production_date >= $2::date AND production_date <= $3::date`,
              [cid, dateFrom, dateTo],
            );
            const downtimes: DowntimeRecord[] = dtRes.rows.map((r) => ({
              id: r.id,
              productionDate: formatPgDate(r.production_date),
              shiftId: r.shift_id,
              machineId: r.machine_id,
              category: r.category as DowntimeCategory,
              durationMinutes: r.duration_minutes,
              reasonCode: r.reason_code,
            }));

            const { results, downtimeOutput } = runCostingBatch(
              runs,
              downtimes,
              rates,
              standards,
              settings,
            );
            const unallocated = downtimeOutput.unallocatedLosses;

            // Supersede previous active rows for this range
            await client.query(
              `UPDATE costing_results SET superseded_at = now()
               WHERE company_id = $1 AND superseded_at IS NULL
                 AND production_date >= $2::date AND production_date <= $3::date`,
              [cid, dateFrom, dateTo],
            );
            await client.query(
              `UPDATE unallocated_downtime_losses SET superseded_at = now()
               WHERE company_id = $1 AND superseded_at IS NULL
                 AND production_date >= $2::date AND production_date <= $3::date`,
              [cid, dateFrom, dateTo],
            );

            for (const r of results) {
              await client.query(
                `INSERT INTO costing_results (
                   id, company_id, production_entry_id, production_date, shift_id, machine_id,
                   part_id, routing_operation_id, engine_version, machine_rate_id, cycle_standard_id,
                   hourly_rate_used, standard_cycle_sec, actual_cycle_sec, cycle_variance_sec,
                   cycle_variance_pct, standard_cost_per_piece, actual_direct_cost_per_piece,
                   batch_direct_cost, rework_pool_cost, scrap_value, productive_seconds_used,
                   productive_time_source, allocated_breakdown_cost, allocated_blockage_cost,
                   allocated_other_cost, allocated_downtime_total, batch_total_cost,
                   data_quality, quality_notes_json, settings_snapshot_json, is_stale
                 ) VALUES (
                   gen_random_uuid(), $1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10,
                   $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22,
                   $23, $24, $25, $26, $27, $28, $29::jsonb, $30::jsonb, false
                 )`,
                [
                  cid,
                  r.entryId,
                  r.productionDate,
                  r.shiftId,
                  r.machineId,
                  r.partId,
                  r.routingOperationId,
                  r.engineVersion,
                  r.machineRateId,
                  r.cycleStandardId,
                  r.hourlyRateUsed?.toFixed(6) ?? null,
                  r.standardCycleSec?.toFixed(6) ?? null,
                  r.actualCycleSec?.toFixed(6) ?? null,
                  r.cycleVarianceSec?.toFixed(6) ?? null,
                  r.cycleVariancePct?.toFixed(6) ?? null,
                  r.standardCostPerPiece?.toFixed(6) ?? null,
                  r.actualDirectCostPerPiece?.toFixed(6) ?? null,
                  r.batchDirectCost?.toFixed(6) ?? null,
                  r.reworkPoolCost.toFixed(6),
                  r.scrapValue.toFixed(6),
                  r.productiveSecondsUsed,
                  r.productiveTimeSource,
                  r.allocatedBreakdownCost.toFixed(6),
                  r.allocatedBlockageCost.toFixed(6),
                  r.allocatedOtherCost.toFixed(6),
                  r.allocatedDowntimeTotal.toFixed(6),
                  r.batchTotalCost?.toFixed(6) ?? null,
                  r.dataQuality,
                  JSON.stringify(r.qualityNotes),
                  JSON.stringify(settings),
                ],
              );
            }

            for (const u of unallocated) {
              await client.query(
                `INSERT INTO unallocated_downtime_losses (
                   id, company_id, production_date, shift_id, machine_id,
                   breakdown_cost, blockage_cost, other_cost,
                   total_unallocated_cost, tracked_other_excluded_cost, reason
                 ) VALUES (gen_random_uuid(), $1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [
                  cid,
                  u.productionDate,
                  u.shiftId,
                  u.machineId,
                  u.breakdownCost.toFixed(6),
                  u.blockageCost.toFixed(6),
                  u.otherCost.toFixed(6),
                  u.totalUnallocatedCost.toFixed(6),
                  u.trackedOtherExcludedCost.toFixed(6),
                  u.reason,
                ],
              );
            }

            const totalDirect = sumDec(results.map((r) => r.batchDirectCost ?? Dec.ZERO));
            const totalAllocDt = sumDec(results.map((r) => r.allocatedDowntimeTotal));
            const totalUnallocDt = sumDec(unallocated.map((u) => u.totalUnallocatedCost));

            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "costing.recalculate",
              entityType: "costing_batch",
              entityId: null,
              after: {
                date_from: dateFrom,
                date_to: dateTo,
                runs_processed: results.length,
                downtime_records_processed: downtimes.length,
                unallocated_records_written: unallocated.length,
              },
              requestId: req.requestId,
            });

            return {
              engine_version: ENGINE_VERSION,
              date_from: dateFrom,
              date_to: dateTo,
              runs_processed: results.length,
              downtime_records_processed: downtimes.length,
              unallocated_records_written: unallocated.length,
              total_direct_cost: totalDirect.toFixed(2),
              total_allocated_downtime_cost: totalAllocDt.toFixed(2),
              total_unallocated_downtime_cost: totalUnallocDt.toFixed(2),
            };
          });

          res.json(summary);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET /api/v1/costing/runs/:production_entry_id
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/costing/runs/:id`,
      summary: "Explain a single production run's costing calculation",
      tags: ["costing"],
      roles: ADMIN_ROLES,
      params: z.object({ id: z.string().uuid() }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT cr.*, m.code AS machine_code, p.code AS part_code, ro.setup_code, s.code AS shift_code
               FROM costing_results cr
               JOIN machines m ON m.company_id = cr.company_id AND m.id = cr.machine_id
               JOIN parts p ON p.company_id = cr.company_id AND p.id = cr.part_id
               JOIN routing_operations ro ON ro.company_id = cr.company_id AND ro.id = cr.routing_operation_id
               JOIN shifts s ON s.company_id = cr.company_id AND s.id = cr.shift_id
               WHERE cr.company_id = $1 AND cr.production_entry_id = $2 AND cr.superseded_at IS NULL`,
              [cid, req.params.id],
            );
            return r.rows[0] ?? null;
          });
          if (!row) { res.status(404).json({ detail: "Costing result not found for production entry" }); return; }
          res.json(row);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET /api/v1/analytics/machines
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/analytics/machines`,
      summary: "Machine-wise direct and downtime-allocated cost summary",
      tags: ["dashboards"],
      roles: ADMIN_ROLES,
      query: dateRangeSchema,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const dateFrom = String(req.query.date_from ?? "2026-12-01");
          const dateTo = String(req.query.date_to ?? "2026-12-31");
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT m.id AS machine_id, m.code AS machine_code, m.name AS machine_name,
                      COUNT(cr.id)::int AS run_count,
                      COALESCE(SUM(cr.productive_seconds_used), 0)::int AS productive_seconds,
                      COALESCE(SUM(cr.batch_direct_cost), 0)::numeric(18,2)::text AS direct_cost,
                      COALESCE(SUM(cr.allocated_downtime_total), 0)::numeric(18,2)::text AS allocated_downtime_cost,
                      COALESCE(SUM(cr.batch_total_cost), 0)::numeric(18,2)::text AS total_cost
               FROM machines m
               LEFT JOIN costing_results cr
                 ON cr.company_id = m.company_id AND cr.machine_id = m.id
                 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date
               WHERE m.company_id = $1 AND m.deleted_at IS NULL
               GROUP BY m.id, m.code, m.name
               ORDER BY m.code`,
              [cid, dateFrom, dateTo],
            );
            return r.rows;
          });
          res.json(rows);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
