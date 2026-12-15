/**
 * P2 Analytics API for CostForge v2 (PDF p. 7 management views + Pareto + Quote Helper).
 * All routes go through registerRoute() with ADMIN_ROLES RBAC.
 */

import type { Express } from "express";
import { z } from "zod";

import { ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, requireAuth, requireRoles } from "../auth/rbac.ts";
import { Dec } from "../costing/decimal.ts";
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1/analytics";
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeQuery = z.object({
  date_from: isoDate.default("2026-12-01"),
  date_to: isoDate.default("2026-12-31"),
});

export function registerAnalyticsP2Routes(app: Express): void {
  // Part-wise profitability & cycle variance
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/parts`,
      summary: "Part-wise direct cost, downtime-allocated cost, rejection, and cycle variance",
      tags: ["analytics"],
      roles: ADMIN_ROLES,
      query: rangeQuery,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT p.id AS part_id, p.code AS part_code, p.name AS part_name,
                      c.name AS customer_name,
                      COUNT(cr.id)::int AS run_count,
                      COALESCE(SUM(pe.rejected_qty), 0)::int AS rejected_qty,
                      COALESCE(SUM(pe.accepted_qty), 0)::int AS total_accepted_across_setups,
                      COALESCE(SUM(cr.batch_direct_cost), 0)::numeric(18,2)::text AS direct_cost,
                      COALESCE(SUM(cr.allocated_downtime_total), 0)::numeric(18,2)::text AS allocated_downtime_cost,
                      COALESCE(SUM(cr.batch_total_cost), 0)::numeric(18,2)::text AS total_cost,
                      COALESCE(AVG(cr.cycle_variance_pct), 0)::numeric(18,2)::text AS avg_cycle_variance_pct
               FROM parts p
               LEFT JOIN customers c ON c.company_id = p.company_id AND c.id = p.customer_id
               LEFT JOIN costing_results cr
                 ON cr.company_id = p.company_id AND cr.part_id = p.id
                 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date
               LEFT JOIN production_entries pe
                 ON pe.company_id = cr.company_id AND pe.id = cr.production_entry_id
               WHERE p.company_id = $1 AND p.deleted_at IS NULL
               GROUP BY p.id, p.code, p.name, c.name
               ORDER BY p.code`,
              [cid, String(req.query.date_from ?? "2026-12-01"), String(req.query.date_to ?? "2026-12-31")],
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

  // Customer-wise summary
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/customers`,
      summary: "Customer-wise direct cost and downtime-allocated cost summary",
      tags: ["analytics"],
      roles: ADMIN_ROLES,
      query: rangeQuery,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT c.id AS customer_id, c.code AS customer_code, c.name AS customer_name,
                      COUNT(cr.id)::int AS run_count,
                      COALESCE(SUM(cr.batch_direct_cost), 0)::numeric(18,2)::text AS direct_cost,
                      COALESCE(SUM(cr.allocated_downtime_total), 0)::numeric(18,2)::text AS allocated_downtime_cost,
                      COALESCE(SUM(cr.batch_total_cost), 0)::numeric(18,2)::text AS total_cost
               FROM customers c
               LEFT JOIN parts p ON p.company_id = c.company_id AND p.customer_id = c.id AND p.deleted_at IS NULL
               LEFT JOIN costing_results cr
                 ON cr.company_id = c.company_id AND cr.part_id = p.id
                 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date
               WHERE c.company_id = $1 AND c.deleted_at IS NULL
               GROUP BY c.id, c.code, c.name
               ORDER BY c.name`,
              [cid, String(req.query.date_from ?? "2026-12-01"), String(req.query.date_to ?? "2026-12-31")],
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

  // Shift-wise summary
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/shifts`,
      summary: "Shift-wise runs, productive minutes, and costs",
      tags: ["analytics"],
      roles: ADMIN_ROLES,
      query: rangeQuery,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT s.id AS shift_id, s.code AS shift_code, s.name AS shift_name,
                      COUNT(cr.id)::int AS run_count,
                      COALESCE(SUM(cr.productive_seconds_used), 0)::int AS productive_seconds,
                      COALESCE(SUM(cr.batch_direct_cost), 0)::numeric(18,2)::text AS direct_cost,
                      COALESCE(SUM(cr.allocated_downtime_total), 0)::numeric(18,2)::text AS allocated_downtime_cost,
                      COALESCE(SUM(cr.batch_total_cost), 0)::numeric(18,2)::text AS total_cost
               FROM shifts s
               LEFT JOIN costing_results cr
                 ON cr.company_id = s.company_id AND cr.shift_id = s.id
                 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date
               WHERE s.company_id = $1 AND s.deleted_at IS NULL
               GROUP BY s.id, s.code, s.name
               ORDER BY s.code`,
              [cid, String(req.query.date_from ?? "2026-12-01"), String(req.query.date_to ?? "2026-12-31")],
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

  // Downtime & Rejection Pareto
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/pareto`,
      summary: "Downtime Pareto by reason code and rejection Pareto",
      tags: ["analytics"],
      roles: ADMIN_ROLES,
      query: rangeQuery,
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const out = await withTenantTransaction(cid, async (client) => {
            const dt = await client.query(
              `SELECT COALESCE(reason_code, 'UNSPECIFIED') AS reason_code, category,
                      SUM(duration_minutes)::int AS total_minutes, COUNT(*)::int AS events
               FROM downtime_entries
               WHERE company_id = $1 AND voided_at IS NULL
                 AND production_date >= $2::date AND production_date <= $3::date
               GROUP BY COALESCE(reason_code, 'UNSPECIFIED'), category
               ORDER BY total_minutes DESC LIMIT 20`,
              [cid, String(req.query.date_from ?? "2026-12-01"), String(req.query.date_to ?? "2026-12-31")],
            );
            const rej = await client.query(
              `SELECT COALESCE(rejection_reason, 'UNSPECIFIED') AS reason,
                      SUM(rejected_qty)::int AS rejected_qty, COUNT(*)::int AS events
               FROM production_entries
               WHERE company_id = $1 AND voided_at IS NULL AND rejected_qty > 0
                 AND production_date >= $2::date AND production_date <= $3::date
               GROUP BY COALESCE(rejection_reason, 'UNSPECIFIED')
               ORDER BY rejected_qty DESC LIMIT 20`,
              [cid, String(req.query.date_from ?? "2026-12-01"), String(req.query.date_to ?? "2026-12-31")],
            );
            return { downtime_pareto: dt.rows, rejection_pareto: rej.rows };
          });
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // Quote Helper (estimate only — does NOT modify any costing formula)
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/quote-helper`,
      summary: "Estimate minimum selling price for a target margin from actual cost (estimate only)",
      tags: ["analytics"],
      roles: ADMIN_ROLES,
      query: z.object({
        actual_cost_per_piece: z.string().regex(/^\d+(\.\d{1,6})?$/),
        target_margin_pct: z.coerce.number().min(0).max(95),
      }),
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res) => {
        const cost = Dec.from(String(req.query.actual_cost_per_piece));
        const marginPct = Dec.from(String(req.query.target_margin_pct));
        const divisor = Dec.ONE.sub(marginPct.div(Dec.HUNDRED));
        const minPrice = cost.div(divisor);
        res.json({
          actual_cost_per_piece: cost.toFixed(2),
          target_margin_pct: marginPct.toFixed(2),
          estimated_min_price_excl_gst: minPrice.toFixed(2),
          estimate_only: true,
          note: "Estimate only based on machine-cost input; confirm material, tooling, freight and GST before quoting.",
        });
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
