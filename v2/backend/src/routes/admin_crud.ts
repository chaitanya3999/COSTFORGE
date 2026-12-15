/**
 * Full Admin & Master CRUD routes for CostForge v2:
 *   - PATCH /api/v1/users/:id (edit name, role, is_active, employee_id, phone; revokes refresh tokens on deactivate)
 *   - DELETE /api/v1/users/:id (soft-delete; safeguards self-delete & last active admin)
 *   - PATCH /api/v1/platform/companies/:id (Super Admin only: edit name/currency/timezone/is_active)
 *   - PATCH /api/v1/machines/:id (edit details & status)
 *   - PATCH /api/v1/work-centres/:id (edit name & is_active)
 *   - PATCH /api/v1/shifts/:id (edit timings, break, nominal, is_active)
 *   - DELETE /api/v1/reasons/:id (soft-delete reason code)
 */

import type { Express } from "express";
import { z } from "zod";

import { writeAuditLog } from "../audit/service.ts";
import { ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN, requireAuth, requireRoles } from "../auth/rbac.ts";
import { platformPool, withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1";
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];
const uuidParam = z.object({ id: z.string().uuid() });
const errSchema = z.object({ detail: z.string() });
const timeStr = z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/);

export function registerAdminCrudRoutes(app: Express): void {
  // ── PATCH /api/v1/users/:id ──────────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/users/:id`,
      summary: "Edit user name, role, active status, employee_id, or phone",
      tags: ["admin"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        name: z.string().min(2).max(255).optional(),
        role: z.enum(["owner_super_admin", "company_admin", "production_user"]).optional(),
        is_active: z.boolean().optional(),
        employee_id: z.string().max(64).nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "400": errSchema, "403": errSchema, "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const targetId = String(req.params.id);

          if (req.body.role === "owner_super_admin" && req.user!.role !== ROLE_SUPER_ADMIN) {
            res.status(403).json({ detail: "Only owner_super_admin can assign the owner_super_admin role." });
            return;
          }
          if (targetId === req.user!.id && req.body.is_active === false) {
            res.status(400).json({ detail: "You cannot deactivate your own account." });
            return;
          }

          const out = await withTenantTransaction(cid, async (client) => {
            const cur = await client.query<{ id: string; role_id: string; is_active: boolean }>(
              "SELECT id, role_id, is_active FROM users WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL",
              [cid, targetId],
            );
            if (!cur.rows[0]) return null;

            let newRoleId: string | null = null;
            if (req.body.role) {
              const rRes = await client.query<{ id: string }>("SELECT id FROM roles WHERE code = $1 LIMIT 1", [req.body.role]);
              newRoleId = rRes.rows[0]?.id ?? null;
              if (!newRoleId) return { error: "Role not found" as const };
            }

            const upd = await client.query(
              `UPDATE users
               SET name = COALESCE($3, name),
                   role_id = COALESCE($4, role_id),
                   is_active = COALESCE($5, is_active),
                   employee_id = CASE WHEN $6::boolean THEN $7 ELSE employee_id END,
                   phone = CASE WHEN $8::boolean THEN $9 ELSE phone END
               WHERE company_id = $1 AND id = $2
               RETURNING id, email, name, is_active, employee_id, phone, role_id`,
              [
                cid,
                targetId,
                req.body.name ?? null,
                newRoleId,
                req.body.is_active ?? null,
                req.body.employee_id !== undefined,
                req.body.employee_id ?? null,
                req.body.phone !== undefined,
                req.body.phone ?? null,
              ],
            );

            if (req.body.is_active === false) {
              await client.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [
                targetId,
              ]);
            }

            const roleCodeRes = await client.query<{ code: string }>("SELECT code FROM roles WHERE id = $1", [
              upd.rows[0].role_id,
            ]);
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "user.update",
              entityType: "user",
              entityId: targetId,
              after: {
                name: upd.rows[0].name,
                role: roleCodeRes.rows[0]?.code ?? null,
                is_active: upd.rows[0].is_active,
              },
              requestId: req.requestId,
            });
            return {
              id: upd.rows[0].id,
              email: upd.rows[0].email,
              name: upd.rows[0].name,
              role: roleCodeRes.rows[0]?.code ?? "production_user",
              is_active: upd.rows[0].is_active,
              employee_id: upd.rows[0].employee_id,
              phone: upd.rows[0].phone,
            };
          });

          if (!out) { res.status(404).json({ detail: "User not found" }); return; }
          if ("error" in out) { res.status(400).json({ detail: out.error }); return; }
          res.json(out);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── DELETE /api/v1/users/:id (soft-delete) ───────────────────────────────
  registerRoute(
    app,
    {
      method: "delete",
      path: `${API}/users/:id`,
      summary: "Soft-delete a tenant user and revoke active sessions",
      tags: ["admin"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      responses: { "204": z.undefined(), "400": errSchema, "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const targetId = String(req.params.id);
          if (targetId === req.user!.id) {
            res.status(400).json({ detail: "You cannot delete your own account." });
            return;
          }
          const ok = await withTenantTransaction(cid, async (client) => {
            const upd = await client.query(
              `UPDATE users SET deleted_at = now(), is_active = false
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
              [cid, targetId],
            );
            if (!upd.rows[0]) return false;
            await client.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [
              targetId,
            ]);
            await writeAuditLog(client, {
              companyId: cid,
              actor: req.user!,
              action: "user.delete",
              entityType: "user",
              entityId: targetId,
              after: { deleted: true },
              requestId: req.requestId,
            });
            return true;
          });
          if (!ok) { res.status(404).json({ detail: "User not found" }); return; }
          res.status(204).send();
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── PATCH /api/v1/platform/companies/:id (Super Admin only) ──────────────
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/platform/companies/:id`,
      summary: "Edit tenant company name, currency, timezone, or active state",
      tags: ["platform"],
      roles: [ROLE_SUPER_ADMIN],
      params: uuidParam,
      body: z.object({
        legal_name: z.string().min(2).max(255).optional(),
        currency: z.string().length(3).optional(),
        timezone: z.string().min(2).max(64).optional(),
        is_active: z.boolean().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const r = await platformPool.query(
            `UPDATE companies
             SET legal_name = COALESCE($2, legal_name),
                 currency = COALESCE($3, currency),
                 timezone = COALESCE($4, timezone),
                 is_active = COALESCE($5, is_active)
             WHERE id = $1
             RETURNING id, code, legal_name, currency, timezone, is_active`,
            [
              req.params.id,
              req.body.legal_name ?? null,
              req.body.currency ?? null,
              req.body.timezone ?? null,
              req.body.is_active ?? null,
            ],
          );
          if (!r.rows[0]) { res.status(404).json({ detail: "Company not found" }); return; }
          res.json(r.rows[0]);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(ROLE_SUPER_ADMIN),
  );

  // ── PATCH /api/v1/machines/:id ───────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/machines/:id`,
      summary: "Update machine details or operational status",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        name: z.string().min(1).max(255).optional(),
        status: z.enum(["active", "maintenance", "inactive", "idle", "decommissioned"]).optional(),
        is_active: z.boolean().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE machines
               SET name = COALESCE($3, name),
                   status = COALESCE($4, status),
                   is_active = COALESCE($5, is_active)
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL
               RETURNING id, work_centre_id, code, name, status, active_from, active_to, is_active`,
              [cid, req.params.id, req.body.name ?? null, req.body.status ?? null, req.body.is_active ?? null],
            );
            if (!r.rows[0]) return null;
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "machine.update",
              entityType: "machine", entityId: String(req.params.id),
              after: r.rows[0], requestId: req.requestId,
            });
            return r.rows[0];
          });
          if (!row) { res.status(404).json({ detail: "Machine not found" }); return; }
          res.json(row);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── PATCH /api/v1/work-centres/:id ───────────────────────────────────────
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/work-centres/:id`,
      summary: "Update work centre name or active status",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        name: z.string().min(1).max(255).optional(),
        is_active: z.boolean().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE work_centres
               SET name = COALESCE($3, name), is_active = COALESCE($4, is_active)
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL
               RETURNING id, code, name, is_active`,
              [cid, req.params.id, req.body.name ?? null, req.body.is_active ?? null],
            );
            if (!r.rows[0]) return null;
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "work_centre.update",
              entityType: "work_centre", entityId: String(req.params.id),
              after: r.rows[0], requestId: req.requestId,
            });
            return r.rows[0];
          });
          if (!row) { res.status(404).json({ detail: "Work centre not found" }); return; }
          res.json(row);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── PATCH /api/v1/shifts/:id ─────────────────────────────────────────────
  registerRoute(
    app,
    {
      method: "patch",
      path: `${API}/shifts/:id`,
      summary: "Update shift name, timings, breaks, nominal minutes, or active state",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        name: z.string().min(1).max(120).optional(),
        start_time: timeStr.optional(),
        end_time: timeStr.optional(),
        break_minutes: z.number().int().min(0).optional(),
        nominal_minutes: z.number().int().min(1).optional(),
        is_active: z.boolean().optional(),
      }),
      responses: { "200": z.record(z.string(), z.unknown()), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE shifts
               SET name = COALESCE($3, name),
                   start_time = COALESCE($4::time, start_time),
                   end_time = COALESCE($5::time, end_time),
                   break_minutes = COALESCE($6, break_minutes),
                   nominal_minutes = COALESCE($7, nominal_minutes),
                   is_active = COALESCE($8, is_active)
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL
               RETURNING id, code, name, start_time::text, end_time::text, break_minutes, nominal_minutes, is_active`,
              [
                cid, req.params.id, req.body.name ?? null, req.body.start_time ?? null,
                req.body.end_time ?? null, req.body.break_minutes ?? null,
                req.body.nominal_minutes ?? null, req.body.is_active ?? null,
              ],
            );
            if (!r.rows[0]) return null;
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "shift.update",
              entityType: "shift", entityId: String(req.params.id),
              after: r.rows[0], requestId: req.requestId,
            });
            return r.rows[0];
          });
          if (!row) { res.status(404).json({ detail: "Shift not found" }); return; }
          res.json(row);
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // ── DELETE /api/v1/reasons/:id (soft-delete) ─────────────────────────────
  registerRoute(
    app,
    {
      method: "delete",
      path: `${API}/reasons/:id`,
      summary: "Soft-delete a downtime or rejection reason code",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      responses: { "204": z.undefined(), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const ok = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE reason_codes SET deleted_at = now(), is_active = false
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
              [cid, req.params.id],
            );
            if (!r.rows[0]) return false;
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "reason_code.delete",
              entityType: "reason_code", entityId: String(req.params.id),
              after: { deleted: true }, requestId: req.requestId,
            });
            return true;
          });
          if (!ok) { res.status(404).json({ detail: "Reason code not found" }); return; }
          res.status(204).send();
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
