/**
 * P1 Additions API for CostForge v2:
 *   - Reason Masters (GET/POST/DELETE /api/v1/reasons)
 *   - Manual single-run production & downtime entries (/api/v1/entries/*)
 *   - Shift completeness checklist (/api/v1/data-quality/completeness)
 *   - Data-quality summary (/api/v1/data-quality/summary)
 *   - Platform tenant provisioning (POST /api/v1/platform/companies)
 *   - Password change & admin reset (/api/v1/auth/change-password, /api/v1/users/:id/reset-password)
 */

import crypto from "node:crypto";
import type { Express } from "express";
import { z } from "zod";

import { writeAuditLog } from "../audit/service.ts";
import {
  ROLE_COMPANY_ADMIN,
  ROLE_PRODUCTION_USER,
  ROLE_SUPER_ADMIN,
  requireAuth,
  requireRoles,
} from "../auth/rbac.ts";
import { hashPassword, verifyPassword } from "../auth/security.ts";
import { deriveElapsedSeconds } from "../costing/engine.ts";
import { platformPool, withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";
import { computeProductionFingerprint } from "../imports/validator.ts";

const API = "/api/v1";
const ALL_ROLES = [ROLE_SUPER_ADMIN, ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER];
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const errSchema = z.object({ detail: z.string() });

export function registerP1AdditionRoutes(app: Express): void {
  // ── Reason Masters ───────────────────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/reasons`,
      summary: "List coded downtime and rejection reason masters",
      tags: ["masters"],
      roles: ALL_ROLES,
      query: z.object({ category: z.string().optional() }),
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const cat = typeof req.query.category === "string" ? req.query.category : null;
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = cat
              ? await client.query(
                  `SELECT id, category, code, label, is_active FROM reason_codes
                   WHERE company_id = $1 AND category = $2 AND deleted_at IS NULL ORDER BY code`,
                  [cid, cat],
                )
              : await client.query(
                  `SELECT id, category, code, label, is_active FROM reason_codes
                   WHERE company_id = $1 AND deleted_at IS NULL ORDER BY category, code`,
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
    requireRoles(...ALL_ROLES),
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/reasons`,
      summary: "Create a downtime or rejection reason code",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({
        category: z.enum(["downtime_breakdown", "downtime_blockage", "downtime_other", "rejection"]),
        code: z.string().min(1).max(64),
        label: z.string().min(2).max(255),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO reason_codes (id, company_id, category, code, label, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, true)
               RETURNING id, category, code, label, is_active`,
              [cid, req.body.category, code, String(req.body.label).trim()],
            );
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "reason_code.create",
              entityType: "reason_code",
              entityId: r.rows[0].id,
              after: { category: req.body.category, code },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if ((err as { code?: string })?.code === "23505") {
            res.status(409).json({ detail: "Reason code already exists in this category" });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── Manual Single-Run Production Entry (no financial fields returned) ───
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/entries/production`,
      summary: "Manually record a single shift production run",
      tags: ["imports"],
      roles: ALL_ROLES,
      body: z.object({
        production_date: isoDate,
        shift_id: z.string().uuid(),
        machine_id: z.string().uuid(),
        part_id: z.string().uuid(),
        routing_operation_id: z.string().uuid(),
        run_start: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
        run_end: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
        productive_seconds: z.number().int().min(0).nullable().optional(),
        total_produced_qty: z.number().int().min(0),
        accepted_qty: z.number().int().min(0),
        rejected_qty: z.number().int().min(0),
        rework_qty: z.number().int().min(0).default(0),
        rejection_reason: z.string().max(500).nullable().optional(),
        operator_note: z.string().max(500).nullable().optional(),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "400": errSchema, "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          if (req.body.accepted_qty + req.body.rejected_qty + req.body.rework_qty > req.body.total_produced_qty) {
            res.status(400).json({ detail: "accepted + rejected + rework exceeds total produced quantity" });
            return;
          }
          const elapsed = deriveElapsedSeconds(req.body.run_start, req.body.run_end);
          const batchId = crypto.randomUUID();
          const fp = computeProductionFingerprint({
            companyId: cid,
            productionDate: req.body.production_date,
            shiftCode: req.body.shift_id,
            machineCode: req.body.machine_id,
            partCode: req.body.part_id,
            setupCode: req.body.routing_operation_id,
            runStart: req.body.run_start,
            runEnd: req.body.run_end,
          });
          const row = await withTenantTransaction(cid, async (client) => {
            await client.query(
              `INSERT INTO import_batches (id, company_id, import_type, file_name, file_hash, file_size_bytes, status, total_rows, valid_rows, error_rows, duplicate_rows, commit_mode, uploaded_by, committed_at)
               VALUES ($1,$2,'production','manual_entry',$3,0,'committed',1,1,0,0,'manual',$4,now())`,
              [batchId, cid, fp, req.user!.id],
            );
            const r = await client.query(
              `INSERT INTO production_entries (
                 id, company_id, import_batch_id, production_date, shift_id, machine_id, part_id,
                 routing_operation_id, run_start, run_end, elapsed_seconds, productive_seconds,
                 productive_time_source, total_produced_qty, accepted_qty, rejected_qty, rework_qty,
                 rejection_reason, scrap_value, material_cost, operator_note, row_fingerprint
               ) VALUES (gen_random_uuid(),$1,$2,$3::date,$4,$5,$6,$7,$8::time,$9::time,$10,$11,$12,$13,$14,$15,$16,$17,0,0,$18,$19)
               RETURNING id, production_date, elapsed_seconds, productive_seconds, total_produced_qty, accepted_qty, rejected_qty`,
              [
                cid, batchId, req.body.production_date, req.body.shift_id, req.body.machine_id,
                req.body.part_id, req.body.routing_operation_id, req.body.run_start, req.body.run_end,
                elapsed, req.body.productive_seconds ?? null,
                req.body.productive_seconds != null ? "verified_reported" : "missing",
                req.body.total_produced_qty, req.body.accepted_qty, req.body.rejected_qty, req.body.rework_qty,
                req.body.rejection_reason ?? null, req.body.operator_note ?? null, fp,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "entry.production.create",
              entityType: "production_entry", entityId: r.rows[0].id,
              after: { production_date: req.body.production_date, accepted_qty: req.body.accepted_qty },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if ((err as { code?: string })?.code === "23505") {
            res.status(409).json({ detail: "Duplicate production entry" });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );

  // ── Manual Single Downtime Entry ─────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/entries/downtime`,
      summary: "Manually record a machine-shift downtime entry",
      tags: ["imports"],
      roles: ALL_ROLES,
      body: z.object({
        production_date: isoDate,
        shift_id: z.string().uuid(),
        machine_id: z.string().uuid(),
        category: z.enum(["breakdown", "blockage", "other"]),
        duration_minutes: z.number().int().min(1),
        reason_code: z.string().max(64).nullable().optional(),
        reason_description: z.string().max(500).nullable().optional(),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const batchId = crypto.randomUUID();
          const row = await withTenantTransaction(cid, async (client) => {
            await client.query(
              `INSERT INTO import_batches (id, company_id, import_type, file_name, file_hash, file_size_bytes, status, total_rows, valid_rows, error_rows, duplicate_rows, commit_mode, uploaded_by, committed_at)
               VALUES ($1,$2,'downtime','manual_entry',$3,0,'committed',1,1,0,0,'manual',$4,now())`,
              [batchId, cid, crypto.randomUUID().replace(/-/g, "").padEnd(64, "0"), req.user!.id],
            );
            const r = await client.query(
              `INSERT INTO downtime_entries (id, company_id, import_batch_id, production_date, shift_id, machine_id, category, duration_minutes, reason_code, reason_description)
               VALUES (gen_random_uuid(),$1,$2,$3::date,$4,$5,$6,$7,$8,$9)
               RETURNING id, production_date, category, duration_minutes, reason_code`,
              [
                cid, batchId, req.body.production_date, req.body.shift_id, req.body.machine_id,
                req.body.category, req.body.duration_minutes, req.body.reason_code ?? null,
                req.body.reason_description ?? null,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "entry.downtime.create",
              entityType: "downtime_entry", entityId: r.rows[0].id,
              after: { category: req.body.category, duration_minutes: req.body.duration_minutes },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if ((err as { code?: string })?.code === "23505") {
            res.status(409).json({ detail: "Duplicate downtime entry for this machine/shift/category/reason" });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );

  // ── Shift Completeness Checklist ─────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/data-quality/completeness`,
      summary: "Check which machine-shifts have no uploaded data for a given date",
      tags: ["data-quality"],
      roles: ALL_ROLES,
      query: z.object({ date: isoDate }),
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const date = String(req.query.date);
          const out = await withTenantTransaction(cid, async (client) => {
            const missing = await client.query(
              `SELECT m.code AS machine_code, s.code AS shift_code
               FROM machines m
               CROSS JOIN shifts s
               WHERE m.company_id = $1 AND m.deleted_at IS NULL AND m.status = 'active'
                 AND s.company_id = $1 AND s.deleted_at IS NULL AND s.is_active = true
                 AND NOT EXISTS (
                   SELECT 1 FROM production_entries pe
                   WHERE pe.company_id = $1 AND pe.machine_id = m.id AND pe.shift_id = s.id
                     AND pe.production_date = $2::date AND pe.voided_at IS NULL
                 )
               ORDER BY m.code, s.code`,
              [cid, date],
            );
            return { date, missing_count: missing.rows.length, missing_machine_shifts: missing.rows };
          });
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );

  // ── Data-Quality Summary (Admin only) ────────────────────────────────────
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/data-quality/summary`,
      summary: "Summarize estimated/incomplete runs and masters missing rate/standard/price",
      tags: ["data-quality"],
      roles: ADMIN_ROLES,
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const out = await withTenantTransaction(cid, async (client) => {
            const dq = await client.query<{ data_quality: string; cnt: string }>(
              `SELECT data_quality, COUNT(*)::text AS cnt FROM costing_results
               WHERE company_id = $1 AND superseded_at IS NULL GROUP BY data_quality`,
              [cid],
            );
            const noRate = await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM machines m
               WHERE m.company_id = $1 AND m.deleted_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM machine_rates r WHERE r.company_id = $1 AND r.machine_id = m.id)`,
              [cid],
            );
            const noPrice = await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM parts p
               WHERE p.company_id = $1 AND p.deleted_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM customer_prices cp WHERE cp.company_id = $1 AND cp.part_id = p.id)`,
              [cid],
            );
            const noStd = await client.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM routing_operations ro
               WHERE ro.company_id = $1 AND ro.deleted_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM cycle_time_standards cs WHERE cs.company_id = $1 AND cs.routing_operation_id = ro.id)`,
              [cid],
            );
            const dqMap: Record<string, number> = {};
            for (const r of dq.rows) dqMap[r.data_quality] = Number(r.cnt);
            return {
              data_quality_counts: dqMap,
              machines_missing_rate: Number(noRate.rows[0]?.cnt ?? 0),
              parts_missing_price: Number(noPrice.rows[0]?.cnt ?? 0),
              routings_missing_standard: Number(noStd.rows[0]?.cnt ?? 0),
            };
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

  // ── Password Change & Admin Reset ────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/auth/change-password`,
      summary: "Change current authenticated user's password",
      tags: ["auth"],
      roles: ALL_ROLES,
      body: z.object({
        current_password: z.string().min(1),
        new_password: z.string().min(10).max(128),
      }),
      responses: { "200": z.object({ status: z.string() }), "400": errSchema },
      handler: async (req, res, next) => {
        try {
          const uRes = await platformPool.query<{ password_hash: string }>(
            "SELECT password_hash FROM users WHERE id = $1",
            [req.user!.id],
          );
          if (!uRes.rows[0] || !(await verifyPassword(uRes.rows[0].password_hash, req.body.current_password))) {
            res.status(400).json({ detail: "Current password is incorrect" });
            return;
          }
          const newHash = await hashPassword(req.body.new_password);
          await platformPool.query("UPDATE users SET password_hash = $2 WHERE id = $1", [
            req.user!.id,
            newHash,
          ]);
          res.json({ status: "password_updated" });
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ALL_ROLES),
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/users/:id/reset-password`,
      summary: "Admin reset of a tenant user's password",
      tags: ["admin"],
      roles: ADMIN_ROLES,
      params: z.object({ id: z.string().uuid() }),
      body: z.object({ new_password: z.string().min(10).max(128) }),
      responses: { "200": z.object({ status: z.string() }), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const newHash = await hashPassword(req.body.new_password);
          const upd = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              "UPDATE users SET password_hash = $3 WHERE company_id = $1 AND id = $2 RETURNING id",
              [cid, req.params.id, newHash],
            );
            if (!r.rows[0]) return null;
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "user.password_reset",
              entityType: "user",
              entityId: String(req.params.id),
              after: { reset: true },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          if (!upd) { res.status(404).json({ detail: "User not found" }); return; }
          res.json({ status: "password_reset" });
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── Platform Tenant Provisioning (Super Admin only) ──────────────────────
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/platform/companies`,
      summary: "List all tenant companies for Super Admin company switcher",
      tags: ["platform"],
      roles: [ROLE_SUPER_ADMIN],
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (_req, res, next) => {
        try {
          const r = await platformPool.query(
            "SELECT id, code, legal_name, currency, is_active FROM companies WHERE is_active = true ORDER BY legal_name ASC",
          );
          res.json(r.rows);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(ROLE_SUPER_ADMIN),
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/platform/companies`,
      summary: "Provision a new tenant company with default settings (Super Admin only)",
      tags: ["platform"],
      roles: [ROLE_SUPER_ADMIN],
      body: z.object({
        code: z.string().min(2).max(40),
        legal_name: z.string().min(2).max(255),
        currency: z.string().length(3).default("INR"),
        timezone: z.string().default("Asia/Kolkata"),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = crypto.randomUUID();
          const code = String(req.body.code).trim().toUpperCase();
          await platformPool.query(
            "INSERT INTO companies (id, code, legal_name, currency, timezone, is_active) VALUES ($1,$2,$3,$4,$5,true)",
            [cid, code, String(req.body.legal_name).trim(), req.body.currency, req.body.timezone],
          );
          await platformPool.query("INSERT INTO company_settings (company_id) VALUES ($1)", [cid]);
          res.status(201).json({ id: cid, code, legal_name: req.body.legal_name, is_active: true });
        } catch (err) {
          if ((err as { code?: string })?.code === "23505") {
            res.status(409).json({ detail: "Company code already exists" });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(ROLE_SUPER_ADMIN),
  );
}
