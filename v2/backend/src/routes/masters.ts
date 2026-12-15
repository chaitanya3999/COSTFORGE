/**
 * Vertical Slice 1 — Master Data Write & Read Routes for CostForge v2.
 * Every route goes through registerRoute() with Zod params/query/body, allowlist responses,
 * explicit role metadata, tenant RLS transaction, and append-only audit logging.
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
import { withTenantTransaction } from "../db.ts";
import { registerRoute } from "../http/registry.ts";

const API = "/api/v1";
const ALL_ROLES = [ROLE_SUPER_ADMIN, ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER];
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];

const uuidParam = z.object({ id: z.string().uuid() });
const errSchema = z.object({ detail: z.string() });
const decimalStr = z.string().regex(/^\d+(\.\d{1,6})?$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().optional(),
});

function isPgConflict(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return code === "23505" || code === "23P01" || code === "23503";
}

export function registerMasterSliceRoutes(app: Express): void {
  // POST /work-centres
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/work-centres`,
      summary: "Create a work centre",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({ code: z.string().min(1).max(32), name: z.string().min(1).max(120) }),
      responses: {
        "201": z.object({ id: z.string(), code: z.string(), name: z.string(), is_active: z.boolean() }),
        "409": errSchema,
      },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const name = String(req.body.name).trim();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO work_centres (id, company_id, code, name, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, true)
               RETURNING id, code, name, is_active`,
              [cid, code, name],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "work_centre.create",
              entityType: "work_centre", entityId: r.rows[0].id, after: { code, name },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Work centre code already exists" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // POST /machines
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/machines`,
      summary: "Create a machine",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({
        work_centre_id: z.string().uuid(),
        code: z.string().min(1).max(64),
        name: z.string().min(1).max(255),
        status: z.enum(["active", "inactive", "maintenance"]).default("active"),
        active_from: isoDate.optional(),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const name = String(req.body.name).trim();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO machines (id, company_id, work_centre_id, code, name, status, active_from, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), true)
               RETURNING id, work_centre_id, code, name, status, active_from, active_to, is_active`,
              [cid, req.body.work_centre_id, code, name, req.body.status, req.body.active_from ?? null],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "machine.create",
              entityType: "machine", entityId: r.rows[0].id, after: { code, name },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Machine code exists or invalid work centre" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // DELETE /machines/:id (soft-delete ONLY)
  registerRoute(
    app,
    {
      method: "delete",
      path: `${API}/machines/:id`,
      summary: "Soft-delete a machine",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      responses: { "204": z.undefined(), "404": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const updated = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `UPDATE machines SET is_active = false, status = 'inactive', deleted_at = now()
               WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL RETURNING id`,
              [cid, req.params.id],
            );
            if (r.rowCount === 0) return false;
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "machine.soft_delete",
              entityType: "machine", entityId: String(req.params.id), requestId: req.requestId,
            });
            return true;
          });
          if (!updated) { res.status(404).json({ detail: "Machine not found" }); return; }
          res.status(204).send();
        } catch (err) {
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // POST /machines/:id/rates
  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/machines/:id/rates`,
      summary: "Add effective-dated machine hourly rate",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      params: uuidParam,
      body: z.object({
        hourly_rate: decimalStr,
        effective_from: isoDate,
        effective_to: isoDate.nullable().optional(),
        includes_downtime_allowance: z.boolean().default(false),
        rate_inclusions_note: z.string().max(1000).default(""),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO machine_rates
                 (id, company_id, machine_id, hourly_rate, effective_from, effective_to, includes_downtime_allowance, rate_inclusions_note, created_by)
               VALUES (gen_random_uuid(), $1, $2, $3::numeric, $4::date, $5::date, $6, $7, $8)
               RETURNING id, machine_id, hourly_rate::text, effective_from, effective_to, includes_downtime_allowance, rate_inclusions_note`,
              [
                cid, req.params.id, req.body.hourly_rate, req.body.effective_from,
                req.body.effective_to ?? null, req.body.includes_downtime_allowance,
                req.body.rate_inclusions_note, req.user!.id,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "machine_rate.create",
              entityType: "machine_rate", entityId: r.rows[0].id,
              after: { machine_id: req.params.id, hourly_rate: req.body.hourly_rate },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) {
            res.status(409).json({ detail: "Overlapping effective date range for this machine rate" });
            return;
          }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /customers (Admin only)
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/customers`,
      summary: "List customers (Admin only)",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      query: pageQuery,
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const page = Math.max(1, Number(req.query.page ?? 1));
          const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size ?? 25)));
          const data = await withTenantTransaction(cid, async (client) => {
            const c = await client.query<{ count: string }>(
              "SELECT COUNT(*) AS count FROM customers WHERE company_id = $1 AND deleted_at IS NULL",
              [cid],
            );
            const total = Number(c.rows[0]?.count ?? 0);
            const r = await client.query(
              `SELECT id, code, name, contact_email, is_active FROM customers
               WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code LIMIT $2 OFFSET $3`,
              [cid, pageSize, (page - 1) * pageSize],
            );
            return { items: r.rows, total, page, page_size: pageSize, total_pages: Math.max(1, Math.ceil(total / pageSize)) };
          });
          res.json(data);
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
      path: `${API}/customers`,
      summary: "Create a customer (Admin only)",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({
        code: z.string().min(1).max(64),
        name: z.string().min(1).max(255),
        contact_email: z.string().email().nullable().optional(),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO customers (id, company_id, code, name, contact_email, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, true)
               RETURNING id, code, name, contact_email, is_active`,
              [cid, code, req.body.name.trim(), req.body.contact_email ?? null],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "customer.create",
              entityType: "customer", entityId: r.rows[0].id, after: { code }, requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Customer code already exists" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /customer-prices (strictly Admin only)
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/customer-prices`,
      summary: "List effective-dated customer prices (Admin only)",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      responses: { "200": z.array(z.record(z.string(), z.unknown())) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const rows = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `SELECT id, customer_id, part_id, selling_price::text, unit_of_measure, tax_treatment,
                      gst_rate_pct::text, effective_from, effective_to, notes
               FROM customer_prices WHERE company_id = $1 ORDER BY effective_from DESC`,
              [cid],
            );
            return r.rows;
          });
          res.json(rows);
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
      path: `${API}/customer-prices`,
      summary: "Create effective-dated customer selling price (Admin only)",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({
        customer_id: z.string().uuid(),
        part_id: z.string().uuid(),
        selling_price: decimalStr,
        unit_of_measure: z.string().default("pcs"),
        tax_treatment: z.enum(["exclusive_of_gst", "inclusive_of_gst"]).default("exclusive_of_gst"),
        gst_rate_pct: decimalStr.default("0"),
        effective_from: isoDate,
        effective_to: isoDate.nullable().optional(),
        notes: z.string().default(""),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO customer_prices
                 (id, company_id, customer_id, part_id, selling_price, unit_of_measure, tax_treatment, gst_rate_pct, effective_from, effective_to, notes, created_by)
               VALUES (gen_random_uuid(), $1, $2, $3, $4::numeric, $5, $6, $7::numeric, $8::date, $9::date, $10, $11)
               RETURNING id, customer_id, part_id, selling_price::text, unit_of_measure, tax_treatment, gst_rate_pct::text, effective_from, effective_to, notes`,
              [
                cid, req.body.customer_id, req.body.part_id, req.body.selling_price,
                req.body.unit_of_measure, req.body.tax_treatment, req.body.gst_rate_pct,
                req.body.effective_from, req.body.effective_to ?? null, req.body.notes, req.user!.id,
              ],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "customer_price.create",
              entityType: "customer_price", entityId: r.rows[0].id,
              after: { part_id: req.body.part_id, selling_price: req.body.selling_price },
              requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Overlapping effective date range for customer price" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );

  // GET / POST /parts
  registerRoute(
    app,
    {
      method: "get",
      path: `${API}/parts`,
      summary: "List active parts",
      tags: ["masters"],
      roles: ALL_ROLES,
      query: pageQuery,
      responses: { "200": z.record(z.string(), z.unknown()) },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const page = Math.max(1, Number(req.query.page ?? 1));
          const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size ?? 25)));
          const data = await withTenantTransaction(cid, async (client) => {
            const c = await client.query<{ count: string }>(
              "SELECT COUNT(*) AS count FROM parts WHERE company_id = $1 AND deleted_at IS NULL",
              [cid],
            );
            const total = Number(c.rows[0]?.count ?? 0);
            const r = await client.query(
              `SELECT id, customer_id, code, name, unit_of_measure, is_active FROM parts
               WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code LIMIT $2 OFFSET $3`,
              [cid, pageSize, (page - 1) * pageSize],
            );
            return { items: r.rows, total, page, page_size: pageSize, total_pages: Math.max(1, Math.ceil(total / pageSize)) };
          });
          res.json(data);
        } catch (err) { next(err); }
      },
    },
    requireAuth,
  );

  registerRoute(
    app,
    {
      method: "post",
      path: `${API}/parts`,
      summary: "Create a part",
      tags: ["masters"],
      roles: ADMIN_ROLES,
      body: z.object({
        customer_id: z.string().uuid(),
        code: z.string().min(1).max(64),
        name: z.string().min(1).max(255),
        unit_of_measure: z.string().default("pcs"),
      }),
      responses: { "201": z.record(z.string(), z.unknown()), "409": errSchema },
      handler: async (req, res, next) => {
        try {
          const cid = req.user!.effectiveCompanyId;
          if (!cid) { res.status(400).json({ detail: "Tenant company context required" }); return; }
          const code = String(req.body.code).trim().toUpperCase();
          const row = await withTenantTransaction(cid, async (client) => {
            const r = await client.query(
              `INSERT INTO parts (id, company_id, customer_id, code, name, unit_of_measure, is_active)
               VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, true)
               RETURNING id, customer_id, code, name, unit_of_measure, is_active`,
              [cid, req.body.customer_id, code, req.body.name.trim(), req.body.unit_of_measure],
            );
            await writeAuditLog(client, {
              companyId: cid, actor: req.user!, action: "part.create",
              entityType: "part", entityId: r.rows[0].id, after: { code }, requestId: req.requestId,
            });
            return r.rows[0];
          });
          res.status(201).json(row);
        } catch (err) {
          if (isPgConflict(err)) { res.status(409).json({ detail: "Part code already exists or invalid customer" }); return; }
          next(err);
        }
      },
    },
    requireAuth,
    requireRoles(...ADMIN_ROLES),
  );
}
