/**
 * Slice 3 — AI Improvement Advisor API (Alerts, Actions, Verify workflow).
 * Deterministic rule engine detects issues; deduplicates/escalates by fingerprint.
 * All routes go through registerRoute() with ADMIN_ROLES RBAC.
 */

import type { Express } from "express";
import { z } from "zod";

import { detectCycleTimeIssue, shouldEmitOrEscalate } from "../advisor/rules.ts";
import { writeAuditLog } from "../audit/service.ts";
import { ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, requireAuth, requireRoles } from "../auth/rbac.ts";
import { Dec } from "../costing/decimal.ts";
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1";
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuidParam = z.object({ id: z.string().uuid() });
const errSchema = z.object({ detail: z.string() });

export function registerAdvisorRoutes(app: Express): void {
  // POST /api/v1/alerts/detect
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/alerts/detect`,
      summary: "Run deterministic rule engine to detect new or worsening alerts",
      tags: ["advisor"],
      roles: ADMIN_ROLES,
      body: z.object({
        date_from: isoDate.default("2026-12-01"),
        date_to: isoDate.default("2026-12-31"),
      }),
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const dateFrom = String(req.body.date_from);
          const dateTo = String(req.body.date_to);

          const out = await withTenantTransaction(cid, async (client) => {
            const runsRes = await client.query<{
              part_code: string;
              setup_code: string;
              machine_code: string;
              standard_cycle_sec: string | null;
              actual_cycle_sec: string | null;
            }>(
              `SELECT p.code AS part_code, ro.setup_code, m.code AS machine_code,
                      cr.standard_cycle_sec::text, cr.actual_cycle_sec::text
               FROM costing_results cr
               JOIN parts p ON p.company_id = cr.company_id AND p.id = cr.part_id
               JOIN routing_operations ro ON ro.company_id = cr.company_id AND ro.id = cr.routing_operation_id
               JOIN machines m ON m.company_id = cr.company_id AND m.id = cr.machine_id
               WHERE cr.company_id = $1 AND cr.superseded_at IS NULL
                 AND cr.production_date >= $2::date AND cr.production_date <= $3::date`,
              [cid, dateFrom, dateTo],
            );

            let created = 0;
            let escalated = 0;
            let suppressed = 0;

            for (const row of runsRes.rows) {
              if (!row.standard_cycle_sec || !row.actual_cycle_sec) continue;
              const signal = detectCycleTimeIssue({
                companyId: cid,
                partCode: row.part_code,
                setupCode: row.setup_code,
                machineCode: row.machine_code,
                standardCycleSec: Dec.from(row.standard_cycle_sec),
                actualCycleSec: Dec.from(row.actual_cycle_sec),
              });
              if (!signal) continue;

              const existingRes = await client.query<{ id: string; metric_value: string; occurrence_count: number }>(
                `SELECT id, metric_value::text, occurrence_count FROM alerts
                 WHERE company_id = $1 AND fingerprint = $2 AND status IN ('open','assigned')
                 ORDER BY last_material_change_at DESC LIMIT 1`,
                [cid, signal.fingerprint],
              );
              const existing = existingRes.rows[0] ?? null;
              const decision = shouldEmitOrEscalate(
                existing ? Dec.from(existing.metric_value) : null,
                signal.metricValue,
              );

              if (decision === "suppress") {
                suppressed += 1;
                continue;
              }
              if (decision === "new") {
                await client.query(
                  `INSERT INTO alerts (
                     id, company_id, fingerprint, category, severity, title, confirmed_finding,
                     hypotheses_json, recommended_actions_json, estimated_opportunity_note,
                     source_metrics_json, metric_value, baseline_value, llm_provider,
                     llm_validation_status, is_price_sensitive, status, occurrence_count
                   ) VALUES (
                     gen_random_uuid(), $1, $2, $3, $4, $5, $6,
                     $7::jsonb, $8::jsonb, $9,
                     $10::jsonb, $11, $12, 'template_mock',
                     'validated', $13, 'open', 1
                   )`,
                  [
                    cid,
                    signal.fingerprint,
                    signal.category,
                    signal.severity,
                    signal.title,
                    signal.confirmedFinding,
                    JSON.stringify(signal.hypotheses),
                    JSON.stringify(signal.recommendedActions),
                    signal.estimatedOpportunityNote,
                    JSON.stringify(signal.sourceMetrics),
                    signal.metricValue.toFixed(6),
                    signal.baselineValue?.toFixed(6) ?? null,
                    signal.isPriceSensitive,
                  ],
                );
                created += 1;
              } else if (existing) {
                await client.query(
                  `UPDATE alerts
                   SET severity = $3, confirmed_finding = $4, metric_value = $5,
                       source_metrics_json = $6::jsonb,
                       occurrence_count = occurrence_count + 1,
                       last_material_change_at = now()
                   WHERE company_id = $1 AND id = $2`,
                  [
                    cid,
                    existing.id,
                    signal.severity,
                    signal.confirmedFinding,
                    signal.metricValue.toFixed(6),
                    JSON.stringify(signal.sourceMetrics),
                  ],
                );
                escalated += 1;
              }
            }

            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "alerts.detect",
              entityType: "alert_batch",
              entityId: null,
              after: { date_from: dateFrom, date_to: dateTo, created, escalated, suppressed },
              requestId: req.requestId,
            });
            return { created, escalated, suppressed };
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

  // GET /api/v1/alerts
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/alerts`,
      summary: "List detected advisor alerts",
      tags: ["advisor"],
      roles: ADMIN_ROLES,
      query: z.object({ status: z.string().optional() }),
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const statusFilter = typeof req.query.status === "string" ? req.query.status : null;
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = statusFilter
              ? await client.query(
                  `SELECT id, fingerprint, category, severity, title, confirmed_finding,
                          hypotheses_json, recommended_actions_json, estimated_opportunity_note,
                          source_metrics_json, metric_value::text, baseline_value::text,
                          status, occurrence_count, first_detected_at, last_material_change_at
                   FROM alerts WHERE company_id = $1 AND status = $2
                   ORDER BY last_material_change_at DESC LIMIT 200`,
                  [cid, statusFilter],
                )
              : await client.query(
                  `SELECT id, fingerprint, category, severity, title, confirmed_finding,
                          hypotheses_json, recommended_actions_json, estimated_opportunity_note,
                          source_metrics_json, metric_value::text, baseline_value::text,
                          status, occurrence_count, first_detected_at, last_material_change_at
                   FROM alerts WHERE company_id = $1
                   ORDER BY last_material_change_at DESC LIMIT 200`,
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

  // POST /api/v1/alerts/:id/actions (Assign)
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/alerts/:id/actions`,
      summary: "Assign an owner and due date to an alert",
      tags: ["advisor"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        title: z.string().min(3).max(255),
        description: z.string().max(1000).default(""),
        owner_user_id: z.string().uuid(),
        due_date: isoDate,
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const alertId = String(req.params.id);
          const out = await withTenantTransaction(cid, async (client) => {
            const al = await client.query<{ id: string; source_metrics_json: unknown }>(
              "SELECT id, source_metrics_json FROM alerts WHERE company_id = $1 AND id = $2",
              [cid, alertId],
            );
            if (!al.rows[0]) return null;
            const ins = await client.query(
              `INSERT INTO action_items (
                 id, company_id, alert_id, title, description, owner_user_id, due_date, status, baseline_snapshot_json
               ) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6::date, 'assigned', $7::jsonb)
               RETURNING id, alert_id, title, description, owner_user_id, due_date, status, baseline_snapshot_json`,
              [
                cid,
                alertId,
                String(req.body.title),
                String(req.body.description ?? ""),
                String(req.body.owner_user_id),
                String(req.body.due_date),
                JSON.stringify(al.rows[0].source_metrics_json ?? {}),
              ],
            );
            await client.query("UPDATE alerts SET status = 'assigned' WHERE company_id = $1 AND id = $2", [
              cid,
              alertId,
            ]);
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "action.create",
              entityType: "action_item",
              entityId: ins.rows[0].id,
              after: { alert_id: alertId, owner_user_id: req.body.owner_user_id, due_date: req.body.due_date },
              requestId: req.requestId,
            });
            return ins.rows[0];
          });
          if (!out) { res.status(404).json({ detail: "Alert not found" }); return; }
          res.status(201).json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET /api/v1/actions
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/actions`,
      summary: "List assigned improvement action items",
      tags: ["advisor"],
      roles: ADMIN_ROLES,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT ai.id, ai.alert_id, a.title AS alert_title, ai.title, ai.description,
                      ai.owner_user_id, u.name AS owner_name, ai.due_date, ai.status,
                      ai.verification_notes, ai.verification_snapshot_json
               FROM action_items ai
               JOIN alerts a ON a.company_id = ai.company_id AND a.id = ai.alert_id
               LEFT JOIN users u ON u.id = ai.owner_user_id
               WHERE ai.company_id = $1
               ORDER BY ai.due_date ASC`,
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

  // POST /api/v1/actions/:id/verify
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/actions/:id/verify`,
      summary: "Verify an action item against later shift performance",
      tags: ["advisor"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        outcome: z.enum(["verified", "reopened"]),
        verification_notes: z.string().min(3).max(1000),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const actionId = String(req.params.id);
          const out = await withTenantTransaction(cid, async (client) => {
            const upd = await client.query(
              `UPDATE action_items
               SET status = $3, verification_notes = $4, verified_by = $5,
                   verification_snapshot_json = jsonb_build_object('verified_at', now()::text, 'outcome', $3)
               WHERE company_id = $1 AND id = $2
               RETURNING id, alert_id, status, verification_notes, verification_snapshot_json`,
              [cid, actionId, String(req.body.outcome), String(req.body.verification_notes), req.user!.id],
            );
            if (!upd.rows[0]) return null;
            const alertStatus = req.body.outcome === "verified" ? "resolved" : "open";
            await client.query("UPDATE alerts SET status = $3 WHERE company_id = $1 AND id = $2", [
              cid,
              upd.rows[0].alert_id,
              alertStatus,
            ]);
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "action.verify",
              entityType: "action_item",
              entityId: actionId,
              after: { outcome: req.body.outcome, notes: req.body.verification_notes },
              requestId: req.requestId,
            });
            return upd.rows[0];
          });
          if (!out) { res.status(404).json({ detail: "Action item not found" }); return; }
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
