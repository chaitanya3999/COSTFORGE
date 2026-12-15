/**
 * Completes Vertical Slice 1 in CostForge v2:
 * - GET/POST /parts/:id/routings
 * - PUT /routings/:id/eligible-machines
 * - GET/POST /routings/:id/cycle-standards
 * - GET/POST /shifts
 * - GET/POST /users
 * - PATCH /company/settings
 */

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
import { hashPassword } from "../auth/security.ts";
import { platformPool, withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1";
const ALL_ROLES = [ROLE_SUPER_ADMIN, ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER];
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];

const uuidParam = z.object({ id: z.string().uuid() });
const errSchema = z.object({ detail: z.string() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timeStr = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);

function isPgConflict(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "23505" || code === "23P01" || code === "23503";
}

export function registerMasterExtendedRoutes(app: Express): void {
  // GET /parts/:id/routings
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/parts/:id/routings`,
      summary: "List versioned routing operations for a part",
      tags: ["masters"],
      roles: ALL_ROLES,
      params: uuidParam,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT id, part_id, work_centre_id, sequence, setup_code, setup_name,
                      revision, effective_from, effective_to, is_active
               FROM routing_operations
               WHERE company_id = $1 AND part_id = $2 AND deleted_at IS NULL
               ORDER BY sequence, effective_from DESC`,
              [cid, req.params.id],
            );
            return r.rows;
          });
          res.json(rows);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
  );

  // POST /parts/:id/routings
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/parts/:id/routings`,
      summary: "Create a versioned routing operation for a part",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        work_centre_id: z.string().uuid(),
        sequence: z.number().int().min(1),
        setup_code: z.string().min(1).max(64),
        setup_name: z.string().min(1).max(255),
        revision: z.number().int().min(1).default(1),
        effective_from: isoDate,
        effective_to: isoDate.nullable().optional(),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const setupCode = String(req.body.setup_code).trim().toUpperCase();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO routing_operations
                 (id, company_id, part_id, work_centre_id, sequence, setup_code, setup_name, revision, effective_from, effective_to, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, true)
               RETURNING id, part_id, work_centre_id, sequence, setup_code, setup_name, revision, effective_from, effective_to, is_active`,
              [
                cid, req.params.id, req.body.work_centre_id, req.body.sequence,
                setupCode, req.body.setup_name.trim(), req.body.revision,
                req.body.effective_from, req.body.effective_to ?? null,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "routing_operation.create",
              entityType: "routing_operation", entityId: r.rows[0].id,
              after: { setup_code: setupCode, sequence: req.body.sequence }, requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Overlapping routing effective dates" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // PUT /routings/:id/eligible-machines
  registerRoute(
    app,
    {
      method: "put",
      path: `${API}/routings/:id/eligible-machines`,
      summary: "Replace eligible machines for a routing operation",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        machine_ids: z.array(z.string().uuid()),
        preferred_machine_id: z.string().uuid().nullable().optional(),
      }),
      responses: { "200": z.object({ routing_operation_id: z.string(), count: z.number().int() }) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const uniqueIds = [...new Set<string>(req.body.machine_ids)];
          await withTenantTransaction(cid, async (client) => {
            await client.query(
              "DELETE FROM eligible_machines WHERE company_id = $1 AND routing_operation_id = $2",
              [cid, req.params.id],
            );
            for (const mId of uniqueIds) {
              await client.query(
                `INSERT INTO eligible_machines (id, company_id, routing_operation_id, machine_id, is_preferred)
                 VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
                [cid, req.params.id, mId, mId === req.body.preferred_machine_id],
              );
            }
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "eligible_machines.update",
              entityType: "routing_operation", entityId: String(req.params.id),
              after: { machine_ids: uniqueIds }, requestId: req.requestId,
            });
          });
          res.json({ routing_operation_id: String(req.params.id), count: uniqueIds.length });
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Invalid machine or routing reference" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /routings/:id/cycle-standards
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/routings/:id/cycle-standards`,
      summary: "List versioned cycle-time standards for a routing operation",
      tags: ["masters"],
      roles: ALL_ROLES,
      params: uuidParam,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT id, routing_operation_id, machine_id, standard_cycle_seconds, revision,
                      effective_from, effective_to, reason
               FROM cycle_time_standards
               WHERE company_id = $1 AND routing_operation_id = $2
               ORDER BY revision DESC, effective_from DESC`,
              [cid, req.params.id],
            );
            return r.rows;
          });
          res.json(rows);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/routings/:id/cycle-standards`,
      summary: "Create a versioned cycle-time standard",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        machine_id: z.string().uuid().nullable().optional(),
        standard_cycle_seconds: z.number().int().positive(),
        revision: z.number().int().min(1).default(1),
        effective_from: isoDate,
        effective_to: isoDate.nullable().optional(),
        reason: z.string().max(1000).default(""),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO cycle_time_standards
                 (id, company_id, routing_operation_id, machine_id, standard_cycle_seconds, revision, effective_from, effective_to, reason, created_by)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6::date, $7::date, $8, $9)
               RETURNING id, routing_operation_id, machine_id, standard_cycle_seconds, revision, effective_from, effective_to, reason`,
              [
                cid, req.params.id, req.body.machine_id ?? null, req.body.standard_cycle_seconds,
                req.body.revision, req.body.effective_from, req.body.effective_to ?? null,
                req.body.reason, req.user!.id,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "cycle_standard.create",
              entityType: "cycle_time_standard", entityId: r.rows[0].id,
              after: { standard_cycle_seconds: req.body.standard_cycle_seconds }, requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Overlapping cycle-time standard dates" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /shifts
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/shifts`,
      summary: "List active shifts",
      tags: ["company"],
      roles: ALL_ROLES,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT id, code, name, start_time, end_time, break_minutes, nominal_minutes, is_active
               FROM shifts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code`,
              [cid],
            );
            return r.rows;
          });
          res.json(rows);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/shifts`,
      summary: "Create a shift definition",
      tags: ["company"],
      roles: ADMIN_ROLES,
      body: z.object({
        code: z.string().min(1).max(32),
        name: z.string().min(1).max(120),
        start_time: timeStr,
        end_time: timeStr,
        break_minutes: z.number().int().min(0).default(30),
        nominal_minutes: z.number().int().positive().default(480),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO shifts (id, company_id, code, name, start_time, end_time, break_minutes, nominal_minutes, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4::time, $5::time, $6, $7, true)
               RETURNING id, code, name, start_time, end_time, break_minutes, nominal_minutes, is_active`,
              [cid, code, req.body.name.trim(), req.body.start_time, req.body.end_time, req.body.break_minutes, req.body.nominal_minutes],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "shift.create",
              entityType: "shift", entityId: r.rows[0].id, after: { code }, requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Shift code already exists" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /users (Admin only)
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/users`,
      summary: "List users in tenant company",
      tags: ["company"],
      roles: ADMIN_ROLES,
      responses: {
        "200": z.array(z.object({ id: z.string(), email: z.string(), name: z.string(), role: z.string(), is_active: z.boolean() })),
      },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const r = await platformPool.query(
            `SELECT u.id, u.email, u.name, r.code AS role, u.is_active
             FROM users u JOIN roles r ON r.id = u.role_id
             WHERE u.company_id = $1 AND u.deleted_at IS NULL ORDER BY u.email`,
            [cid],
          );
          res.json(r.rows);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/users`,
      summary: "Create a tenant user (Argon2id)",
      tags: ["company"],
      roles: ADMIN_ROLES,
      body: z.object({
        email: z.string().email().max(255),
        name: z.string().min(1).max(255),
        password: z.string().min(10).max(255),
        role_code: z.enum(["company_admin", "production_user"]),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const roleRes = await platformPool.query<{ id: string }>("SELECT id FROM roles WHERE code = $1", [
            req.body.role_code,
          ]);
          const roleId = roleRes.rows[0]?.id;
          if (!roleId) { res.status(400).json({ detail: "Invalid role code" }); return; }
          const pwHash = await hashPassword(String(req.body.password));
          const email = String(req.body.email).trim().toLowerCase();
          const r = await platformPool.query(
            `INSERT INTO users (id, company_id, email, name, password_hash, role_id, is_active)
             VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, true)
             RETURNING id, email, name, is_active`,
            [cid, email, req.body.name.trim(), pwHash, roleId],
          );
          await withTenantTransaction(cid, async (client) => {
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "user.create",
              entityType: "user", entityId: r.rows[0].id, after: { email, role: req.body.role_code },
              requestId: req.requestId,
            });
          });
          res.status(201).json({ ...r.rows[0], role: req.body.role_code });
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Email already registered" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // PATCH /company/settings (Admin only)
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/company/settings`,
      summary: "Update tenant company settings",
      tags: ["company"],
      roles: ADMIN_ROLES,
      body: z.object({
        price_tax_treatment: z.enum(["exclusive_of_gst", "inclusive_of_gst"]).optional(),
        productive_time_mode: z.enum(["require_verified_else_estimated", "require_verified_else_incomplete", "elapsed_minus_recorded_deductions"]).optional(),
        quality_cost_treatment: z.enum(["accepted_only_no_scrap_credit", "accepted_only_net_scrap_value", "total_produced_basis"]).optional(),
        rework_treatment: z.enum(["exclude_from_accepted", "separate_rework_pool"]).optional(),
        downtime_allocation_method: z.enum(["proportional_productive_minutes", "quantity_proportional"]).optional(),
        other_downtime_policy: z.enum(["track_separately_exclude_from_allocation", "include_other_in_downtime_allocation"]).optional(),
        rounding_mode: z.enum(["ROUND_HALF_UP", "ROUND_HALF_EVEN"]).optional(),
        currency_decimal_places: z.number().int().min(0).max(6).optional(),
        unit_cost_decimal_places: z.number().int().min(0).max(6).optional(),
        external_llm_enabled: z.boolean().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const entries = Object.entries(req.body as Record<string, unknown>).filter(([, v]) => v !== undefined);
          if (entries.length === 0) { res.status(400).json({ detail: "No fields provided to update" }); return; }
          const sets = entries.map(([k], i) => `${k} = $${i + 2}`).join(", ");
          const values = entries.map(([, v]) => v);
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE company_settings SET ${sets}, updated_at = now() WHERE company_id = $1 RETURNING *`,
              [cid, ...values],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "company_settings.update",
              entityType: "company_settings", entityId: cid, after: req.body as Record<string, unknown>,
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.json(row);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
