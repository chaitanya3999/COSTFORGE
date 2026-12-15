/**
 * Slice 4 — Report Export (CSV with formula-injection guard)
 * Slice 5 — Pilot Reconciliation API
 * All routes go through registerRoute() with ADMIN_ROLES RBAC.
 */

import type { Express } from "express";
import { z } from "zod";

import { writeAuditLog } from "../audit/service.ts";
import { ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, requireAuth, requireRoles } from "../auth/rbac.ts";
import { Dec } from "../costing/decimal.ts";
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";
import { sanitizeCsvCell } from "../imports/validator.ts";

const API = "/api/v1";
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const errSchema = z.object({ detail: z.string() });

export function registerExportAndPilotRoutes(app: Express): void {
  // GET /api/v1/reports/export
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/reports/export`,
      summary: "Export Dashboard A or B costing results as CSV (formula-injection safe)",
      tags: ["reports"],
      roles: ADMIN_ROLES,
      query: z.object({
        view: z.enum(["a", "b"]).default("a"),
        date_from: isoDate.default("2026-12-01"),
        date_to: isoDate.default("2026-12-31"),
      }),
      responses: { "200": z.string() },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const view = req.query.view === "b" ? "b" : "a";
          const dateFrom = String(req.query.date_from ?? "2026-12-01");
          const dateTo = String(req.query.date_to ?? "2026-12-31");

          const csv = await withTenantTransaction(cid, async (client) => {
            const r = await client.query<{
              production_date: Date | string;
              shift_code: string;
              machine_code: string;
              part_code: string;
              setup_code: string;
              standard_cycle_sec: string | null;
              actual_cycle_sec: string | null;
              batch_direct_cost: string | null;
              allocated_breakdown_cost: string;
              allocated_blockage_cost: string;
              batch_total_cost: string | null;
              data_quality: string;
            }>(
              `SELECT cr.production_date, s.code AS shift_code, m.code AS machine_code,
                      p.code AS part_code, ro.setup_code,
                      cr.standard_cycle_sec::text, cr.actual_cycle_sec::text,
                      cr.batch_direct_cost::text, cr.allocated_breakdown_cost::text,
                      cr.allocated_blockage_cost::text, cr.batch_total_cost::text,
                      cr.data_quality
               FROM costing_results cr
               JOIN shifts s ON s.company_id = cr.company_id AND s.id = cr.shift_id
               JOIN machines m ON m.company_id = cr.company_id AND m.id = cr.machine_id
               JOIN parts p ON p.company_id = cr.company_id AND p.id = cr.part_id
               JOIN routing_operations ro ON ro.company_id = cr.company_id AND ro.id = cr.routing_operation_id
               WHERE cr.company_id = $1 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date
               ORDER BY cr.production_date, m.code, p.code`,
              [cid, dateFrom, dateTo],
            );

            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "report.export",
              entityType: "costing_report",
              entityId: null,
              after: { view, date_from: dateFrom, date_to: dateTo, row_count: r.rows.length },
              requestId: req.requestId,
            });

            const header =
              view === "a"
                ? "production_date,shift,machine,part,setup,standard_cycle_sec,actual_cycle_sec,direct_cost,data_quality"
                : "production_date,shift,machine,part,setup,standard_cycle_sec,actual_cycle_sec,direct_cost,allocated_breakdown,allocated_blockage,total_cost,data_quality";

            const lines = r.rows.map((row) => {
              const d = typeof row.production_date === "string"
                ? row.production_date.slice(0, 10)
                : row.production_date.toISOString().slice(0, 10);
              const base = [
                d,
                row.shift_code,
                row.machine_code,
                row.part_code,
                row.setup_code,
                row.standard_cycle_sec ?? "",
                row.actual_cycle_sec ?? "",
                row.batch_direct_cost ?? "0",
              ];
              if (view === "b") {
                base.push(
                  row.allocated_breakdown_cost,
                  row.allocated_blockage_cost,
                  row.batch_total_cost ?? "0",
                );
              }
              base.push(row.data_quality);
              return base.map((v) => sanitizeCsvCell(v)).join(",");
            });
            return [header, ...lines].join("\n") + "\n";
          });

          res
            .type("text/csv; charset=utf-8")
            .setHeader("Content-Disposition", `attachment; filename="costforge_dashboard_${view}_${dateFrom}_${dateTo}.csv"`)
            .send(csv);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET /api/v1/pilot/reconciliations
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/pilot/reconciliations`,
      summary: "List pilot reconciliation sign-offs",
      tags: ["pilot"],
      roles: ADMIN_ROLES,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT id, production_entry_id, metric_name, system_value::text, manual_value::text,
                      variance::text, within_tolerance, validator_role, validator_name, notes, checked_at
               FROM pilot_reconciliations WHERE company_id = $1
               ORDER BY checked_at DESC LIMIT 200`,
              [cid],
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

  // POST /api/v1/pilot/reconciliations
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/pilot/reconciliations`,
      summary: "Record a Production/Finance pilot reconciliation check",
      tags: ["pilot"],
      roles: ADMIN_ROLES,
      body: z.object({
        production_entry_id: z.string().uuid(),
        metric_name: z.string().min(2).max(80),
        system_value: z.string().regex(/^-?\d+(\.\d{1,6})?$/),
        manual_value: z.string().regex(/^-?\d+(\.\d{1,6})?$/),
        tolerance: z.string().regex(/^\d+(\.\d{1,6})?$/).default("0.05"),
        validator_role: z.string().min(2).max(40),
        validator_name: z.string().min(2).max(120),
        notes: z.string().max(1000).default(""),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "400": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const sysVal = Dec.from(String(req.body.system_value));
          const manVal = Dec.from(String(req.body.manual_value));
          const tol = Dec.from(String(req.body.tolerance));
          const variance = sysVal.sub(manVal);
          const withinTol = variance.abs().lte(tol);

          const row = await withTenantTransaction(cid, async (client) => {
            const ins = await client.query(
              `INSERT INTO pilot_reconciliations (
                 id, company_id, production_entry_id, metric_name, system_value, manual_value,
                 variance, within_tolerance, validator_role, validator_name, notes
               ) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
               RETURNING id, production_entry_id, metric_name, system_value::text, manual_value::text,
                         variance::text, within_tolerance, validator_role, validator_name, notes, checked_at`,
              [
                cid,
                req.body.production_entry_id,
                req.body.metric_name,
                sysVal.toFixed(6),
                manVal.toFixed(6),
                variance.toFixed(6),
                withinTol,
                req.body.validator_role,
                req.body.validator_name,
                req.body.notes ?? "",
              ],
            );
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "pilot.reconcile",
              entityType: "pilot_reconciliation",
              entityId: ins.rows[0].id,
              after: { metric_name: req.body.metric_name, within_tolerance: withinTol },
              requestId: req.requestId,
            });
            return ins.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
