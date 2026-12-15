import crypto from "node:crypto";

import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { z } from "zod";

import { writeAuditLog } from "./audit/service.ts";
import {
  ROLE_COMPANY_ADMIN,
  ROLE_PRODUCTION_USER,
  ROLE_SUPER_ADMIN,
  requireAuth,
  requireRoles,
} from "./auth/rbac.ts";
import {
  createAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  loginRateLimiter,
  verifyPassword,
} from "./auth/security.ts";
import { config, corsOriginList } from "./config.ts";
import { Dec, sumDec } from "./costing/decimal.ts";
import { closePools, platformPool, withPlatformTransaction, withTenantTransaction } from "./db.ts";
import { checkRefreshOrigin } from "./http/csrf.ts";
import { generateOpenApiSpec, registerRoute } from "./http/registry.ts";
import { registerMasterSliceRoutes } from "./routes/masters.ts";
import { registerMasterExtendedRoutes } from "./routes/masters_extended.ts";

export const app = express();
const REFRESH_COOKIE = "costforge_refresh";
const API = "/api/v1";
const ALL_ROLES = [ROLE_SUPER_ADMIN, ROLE_COMPANY_ADMIN, ROLE_PRODUCTION_USER];
const ADMIN_ROLES = [ROLE_COMPANY_ADMIN, ROLE_SUPER_ADMIN];

// Gate 3: Trust proxy configuration
if (config.TRUST_PROXY === "true") app.set("trust proxy", true);
else if (config.TRUST_PROXY !== "false" && /^\d+$/.test(config.TRUST_PROXY)) {
  app.set("trust proxy", Number(config.TRUST_PROXY));
}

// Gate 3: Security headers via Helmet
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
    hsts: config.NODE_ENV === "production" ? { maxAge: 31536000, includeSubDomains: true } : false,
  }),
);

app.use(cors({ origin: corsOriginList, credentials: true }));
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

// Structured JSON request logging + X-Request-Id
app.use((req: Request, res: Response, next: NextFunction) => {
  const reqId = (req.headers["x-request-id"] as string | undefined) ?? crypto.randomUUID();
  req.requestId = reqId;
  res.setHeader("X-Request-Id", reqId);
  const started = Date.now();
  res.on("finish", () => {
    console.log(
      JSON.stringify({
        event: "http_request",
        request_id: reqId,
        method: req.method,
        path: req.path,
        status_code: res.statusCode,
        duration_ms: Date.now() - started,
      }),
    );
  });
  next();
});

// ── Shared Zod Schemas (Allowlists) ───────────────────────────────────────
const errorSchema = z.object({ detail: z.string() });
const userProfileSchema = z.object({
  id: z.string().uuid(),
  company_id: z.string().uuid().nullable(),
  email: z.string().email(),
  name: z.string(),
  role: z.string(),
  permissions: z.array(z.string()),
});
const tokenResponseSchema = z.object({
  access_token: z.string(),
  token_type: z.literal("bearer"),
  expires_in_seconds: z.number().int(),
  user: userProfileSchema,
});
const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().optional(),
});
const dateRangeQuerySchema = z.object({
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default("2026-12-01"),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default("2026-12-31"),
});
const uuidParamSchema = z.object({ id: z.string().uuid() });

function setRefreshCookie(res: Response, rawToken: string): void {
  res.cookie(REFRESH_COOKIE, rawToken, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: "lax",
    path: `${API}/auth`,
    maxAge: config.REFRESH_TOKEN_EXPIRE_DAYS * 86400 * 1000,
  });
}

// ── Ops Routes ────────────────────────────────────────────────────────────
registerRoute(app, {
  method: "get",
  path: `${API}/health`,
  summary: "Liveness probe",
  tags: ["ops"],
  roles: "public",
  responses: { "200": z.object({ status: z.string(), version: z.string() }) },
  handler: (_req, res) => {
    res.json({ status: "ok", version: "2.0.0-node" });
  },
});

registerRoute(app, {
  method: "get",
  path: `${API}/ready`,
  summary: "Readiness probe (PostgreSQL ping)",
  tags: ["ops"],
  roles: "public",
  responses: { "200": z.object({ status: z.string() }), "503": errorSchema },
  handler: async (_req, res) => {
    try {
      await platformPool.query("SELECT 1");
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ detail: "Database unavailable" });
    }
  },
});

registerRoute(app, {
  method: "get",
  path: "/openapi.json",
  summary: "Generated OpenAPI 3.1 specification",
  tags: ["ops"],
  roles: "public",
  responses: { "200": z.record(z.string(), z.unknown()) },
  handler: (_req, res) => {
    res.json(generateOpenApiSpec("CostForge v2 API", "2.0.0"));
  },
});

// ── Auth Routes ───────────────────────────────────────────────────────────
registerRoute(app, {
  method: "post",
  path: `${API}/auth/login`,
  summary: "Authenticate with email and password",
  tags: ["auth"],
  roles: "public",
  body: z.object({
    email: z.string().email().max(255),
    password: z.string().min(1).max(255),
  }),
  responses: { "200": tokenResponseSchema, "401": errorSchema, "429": errorSchema },
  handler: async (req, res, next) => {
    try {
      const ip = req.ip ?? "unknown";
      const email = String(req.body.email).trim().toLowerCase();
      const password = String(req.body.password);

      if (!loginRateLimiter.allow(`ip:${ip}`, config.LOGIN_RATE_LIMIT_PER_IP)) {
        res.status(429).json({ detail: "Too many login attempts from this IP" });
        return;
      }
      if (!loginRateLimiter.allow(`ip_email:${ip}:${email}`, config.LOGIN_RATE_LIMIT_PER_IP_EMAIL)) {
        res.status(429).json({ detail: "Too many login attempts for this account" });
        return;
      }

      const userRes = await platformPool.query<{
        id: string;
        company_id: string | null;
        email: string;
        name: string;
        password_hash: string;
        role_code: string;
        is_active: boolean;
        deleted_at: string | null;
      }>(
        `SELECT u.id, u.company_id, u.email, u.name, u.password_hash, r.code AS role_code, u.is_active, u.deleted_at
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.email = $1`,
        [email],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null || !(await verifyPassword(password, user.password_hash))) {
        res.status(401).json({ detail: "Invalid email or password" });
        return;
      }

      const permRes = await platformPool.query<{ code: string }>(
        `SELECT p.code FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles r ON r.id = rp.role_id WHERE r.code = $1`,
        [user.role_code],
      );

      const { raw, hash } = generateRefreshToken();
      const familyId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + config.REFRESH_TOKEN_EXPIRE_DAYS * 86400 * 1000);

      await withPlatformTransaction(async (client) => {
        await client.query("UPDATE users SET last_login_at = NOW() WHERE id = $1", [user.id]);
        await client.query(
          `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at)
           VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
          [user.id, hash, familyId, expiresAt],
        );
        await writeAuditLog(client, {
          companyId: user.company_id,
          actor: null,
          actorEmail: user.email,
          actorRole: user.role_code,
          action: "auth.login",
          entityType: "user",
          entityId: user.id,
          requestId: req.requestId,
        });
      });

      const accessToken = createAccessToken({ sub: user.id, cid: user.company_id, role: user.role_code });
      setRefreshCookie(res, raw);
      res.json({
        access_token: accessToken,
        token_type: "bearer",
        expires_in_seconds: config.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user: {
          id: user.id,
          company_id: user.company_id,
          email: user.email,
          name: user.name,
          role: user.role_code,
          permissions: permRes.rows.map((p) => p.code),
        },
      });
    } catch (err) {
      next(err);
    }
  },
});

registerRoute(app, {
  method: "post",
  path: `${API}/auth/refresh`,
  summary: "Rotate refresh token cookie and issue new access JWT",
  tags: ["auth"],
  roles: "public",
  responses: { "200": tokenResponseSchema, "401": errorSchema, "403": errorSchema },
  handler: async (req, res, next) => {
    try {
      const originCheck = checkRefreshOrigin(
        req.headers.origin,
        corsOriginList,
        config.NODE_ENV === "production",
      );
      if (!originCheck.allowed) {
        res.status(403).json({ detail: `Refresh rejected (${originCheck.reason})` });
        return;
      }
      const rawCookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      if (!rawCookie) {
        res.status(401).json({ detail: "Missing refresh token cookie" });
        return;
      }
      const tokenHash = hashRefreshToken(rawCookie);
      const storedRes = await platformPool.query<{
        id: string;
        user_id: string;
        family_id: string;
        expires_at: Date;
        revoked_at: Date | null;
      }>(
        `SELECT id, user_id, family_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1`,
        [tokenHash],
      );
      const stored = storedRes.rows[0];
      if (!stored || new Date(stored.expires_at).getTime() <= Date.now()) {
        res.clearCookie(REFRESH_COOKIE, { path: `${API}/auth` });
        res.status(401).json({ detail: "Invalid or expired refresh token" });
        return;
      }
      if (stored.revoked_at !== null) {
        await platformPool.query(
          "UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL",
          [stored.family_id],
        );
        res.clearCookie(REFRESH_COOKIE, { path: `${API}/auth` });
        res.status(401).json({ detail: "Refresh token reuse detected; session revoked" });
        return;
      }

      const userRes = await platformPool.query<{
        id: string;
        company_id: string | null;
        email: string;
        name: string;
        role_code: string;
        is_active: boolean;
        deleted_at: string | null;
      }>(
        `SELECT u.id, u.company_id, u.email, u.name, r.code AS role_code, u.is_active, u.deleted_at
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [stored.user_id],
      );
      const user = userRes.rows[0];
      if (!user || !user.is_active || user.deleted_at !== null) {
        res.clearCookie(REFRESH_COOKIE, { path: `${API}/auth` });
        res.status(401).json({ detail: "User account is inactive" });
        return;
      }

      const { raw: newRaw, hash: newHash } = generateRefreshToken();
      const newId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + config.REFRESH_TOKEN_EXPIRE_DAYS * 86400 * 1000);
      await platformPool.query(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [newId, user.id, newHash, stored.family_id, expiresAt],
      );
      await platformPool.query(
        "UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_id = $2 WHERE id = $1",
        [stored.id, newId],
      );

      const permRes = await platformPool.query<{ code: string }>(
        `SELECT p.code FROM role_permissions rp
         JOIN permissions p ON p.id = rp.permission_id
         JOIN roles r ON r.id = rp.role_id WHERE r.code = $1`,
        [user.role_code],
      );

      const accessToken = createAccessToken({ sub: user.id, cid: user.company_id, role: user.role_code });
      setRefreshCookie(res, newRaw);
      res.json({
        access_token: accessToken,
        token_type: "bearer",
        expires_in_seconds: config.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user: {
          id: user.id,
          company_id: user.company_id,
          email: user.email,
          name: user.name,
          role: user.role_code,
          permissions: permRes.rows.map((p) => p.code),
        },
      });
    } catch (err) {
      next(err);
    }
  },
});

registerRoute(app, {
  method: "post",
  path: `${API}/auth/logout`,
  summary: "Revoke refresh cookie",
  tags: ["auth"],
  roles: "public",
  responses: { "204": z.undefined() },
  handler: async (req, res, next) => {
    try {
      const rawCookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;
      if (rawCookie) {
        await platformPool.query(
          "UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL",
          [hashRefreshToken(rawCookie)],
        );
      }
      res.clearCookie(REFRESH_COOKIE, { path: `${API}/auth` });
      res.status(204).send();
    } catch (err) {
      next(err);
    }
  },
});

registerRoute(
  app,
  {
    method: "get",
    path: `${API}/auth/me`,
    summary: "Current authenticated user profile",
    tags: ["auth"],
    roles: ALL_ROLES,
    responses: { "200": userProfileSchema },
    handler: (req, res) => {
      res.json({
        id: req.user!.id,
        company_id: req.user!.companyId,
        email: req.user!.email,
        name: req.user!.name,
        role: req.user!.role,
        permissions: req.user!.permissions,
      });
    },
  },
  requireAuth,
);

// ── Work Centres & Machines (allowlist omits hourly_rate for all roles) ───
registerRoute(
  app,
  {
    method: "get",
    path: `${API}/work-centres`,
    summary: "List active work centres",
    tags: ["masters"],
    roles: ALL_ROLES,
    responses: {
      "200": z.array(z.object({ id: z.string(), code: z.string(), name: z.string(), is_active: z.boolean() })),
    },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        const rows = await withTenantTransaction(cid, async (client) => {
          const r = await client.query(
            `SELECT id, code, name, is_active FROM work_centres
             WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code`,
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
);

const machineAllowlistSchema = z.object({
  id: z.string(),
  work_centre_id: z.string(),
  code: z.string(),
  name: z.string(),
  status: z.string(),
  active_from: z.unknown(),
  active_to: z.unknown().nullable(),
  is_active: z.boolean(),
});

registerRoute(
  app,
  {
    method: "get",
    path: `${API}/machines`,
    summary: "List paginated machines (zero hourly_rate exposed)",
    tags: ["masters"],
    roles: ALL_ROLES,
    query: paginationQuerySchema,
    responses: {
      "200": z.object({
        items: z.array(machineAllowlistSchema),
        total: z.number().int(),
        page: z.number().int(),
        page_size: z.number().int(),
        total_pages: z.number().int(),
      }),
    },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        const page = Math.max(1, Number(req.query.page ?? 1));
        const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size ?? 25)));
        const search = String(req.query.search ?? "").trim();

        const data = await withTenantTransaction(cid, async (client) => {
          const cond = search ? "AND (code ILIKE $2 OR name ILIKE $2)" : "";
          const params: unknown[] = search ? [cid, `%${search}%`] : [cid];
          const countRes = await client.query<{ count: string }>(
            `SELECT COUNT(*) AS count FROM machines WHERE company_id = $1 AND deleted_at IS NULL ${cond}`,
            params,
          );
          const total = Number(countRes.rows[0]?.count ?? 0);
          const itemsRes = await client.query(
            `SELECT id, work_centre_id, code, name, status, active_from, active_to, is_active
             FROM machines WHERE company_id = $1 AND deleted_at IS NULL ${cond}
             ORDER BY code LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, pageSize, (page - 1) * pageSize],
          );
          return {
            items: itemsRes.rows,
            total,
            page,
            page_size: pageSize,
            total_pages: Math.max(1, Math.ceil(total / pageSize)),
          };
        });
        res.json(data);
      } catch (err) {
        next(err);
      }
    },
  },
  requireAuth,
);

registerRoute(
  app,
  {
    method: "get",
    path: `${API}/machines/:id/rates`,
    summary: "List effective-dated machine rate history (Admin only)",
    tags: ["masters"],
    roles: ADMIN_ROLES,
    params: uuidParamSchema,
    responses: {
      "200": z.array(
        z.object({
          id: z.string(),
          machine_id: z.string(),
          hourly_rate: z.string(),
          effective_from: z.unknown(),
          effective_to: z.unknown().nullable(),
          includes_downtime_allowance: z.boolean(),
          rate_inclusions_note: z.string(),
        }),
      ),
    },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        const rows = await withTenantTransaction(cid, async (client) => {
          const r = await client.query(
            `SELECT id, machine_id, hourly_rate::text, effective_from, effective_to,
                    includes_downtime_allowance, rate_inclusions_note
             FROM machine_rates
             WHERE company_id = $1 AND machine_id = $2
             ORDER BY effective_from DESC`,
            [cid, req.params.id],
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

// ── Company Settings (Admin / Super Admin only) ───────────────────────────
registerRoute(
  app,
  {
    method: "get",
    path: `${API}/company/settings`,
    summary: "Get tenant company settings & pending confirmation status",
    tags: ["company"],
    roles: ADMIN_ROLES,
    responses: { "200": z.record(z.string(), z.unknown()), "404": errorSchema },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        const row = await withTenantTransaction(cid, async (client) => {
          const r = await client.query("SELECT * FROM company_settings WHERE company_id = $1", [cid]);
          return r.rows[0];
        });
        if (!row) {
          res.status(404).json({ detail: "Settings not found" });
          return;
        }
        res.json(row);
      } catch (err) {
        next(err);
      }
    },
  },
  requireAuth,
  requireRoles(...ADMIN_ROLES),
);

// ── Dashboards A & B (Admin / Super Admin only; 403 for production_user) ──
const dashboardResponseSchema = z.object({
  view: z.enum(["A_DIRECT", "B_DOWNTIME_ALLOCATED"]),
  date_from: z.string(),
  date_to: z.string(),
  kpis: z.object({
    production_quantity: z.number().int(),
    customer_revenue: z.string(),
    manufacturing_cost: z.string(),
    profit_loss: z.string(),
    machine_cost_margin_pct: z.string().nullable(),
    productive_machine_cost: z.string(),
    allocated_breakdown_cost: z.string(),
    allocated_blockage_cost: z.string(),
    allocated_other_cost: z.string(),
    unallocated_downtime_cost: z.string(),
    data_quality_counts: z.record(z.string(), z.number().int()),
  }),
  cycle_bars: z.array(z.unknown()),
  stale_count: z.number().int(),
});

async function buildDashboard(
  view: "A_DIRECT" | "B_DOWNTIME_ALLOCATED",
  companyId: string,
  dateFrom: string,
  dateTo: string,
) {
  return withTenantTransaction(companyId, async (client) => {
    const cRes = await client.query<{
      batch_direct_cost: string | null;
      allocated_breakdown_cost: string;
      allocated_blockage_cost: string;
      allocated_other_cost: string;
      data_quality: string;
      is_stale: boolean;
    }>(
      `SELECT batch_direct_cost::text, allocated_breakdown_cost::text,
              allocated_blockage_cost::text, allocated_other_cost::text,
              data_quality, is_stale
       FROM costing_results
       WHERE company_id = $1 AND superseded_at IS NULL
         AND production_date >= $2 AND production_date <= $3`,
      [companyId, dateFrom, dateTo],
    );
    const unallocRes = await client.query<{ total_unallocated_cost: string }>(
      `SELECT COALESCE(SUM(total_unallocated_cost), 0)::text AS total_unallocated_cost
       FROM unallocated_downtime_losses
       WHERE company_id = $1 AND superseded_at IS NULL
         AND production_date >= $2 AND production_date <= $3`,
      [companyId, dateFrom, dateTo],
    );

    const rows = cRes.rows;
    const includeDt = view === "B_DOWNTIME_ALLOCATED";
    const sumDirect = sumDec(rows.map((r) => (r.batch_direct_cost ? Dec.from(r.batch_direct_cost) : Dec.ZERO)));
    const sumBkdn = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_breakdown_cost))) : Dec.ZERO;
    const sumBlk = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_blockage_cost))) : Dec.ZERO;
    const sumOth = includeDt ? sumDec(rows.map((r) => Dec.from(r.allocated_other_cost))) : Dec.ZERO;
    const sumMfg = sumDirect.add(sumBkdn).add(sumBlk).add(sumOth);
    const sumUnalloc = Dec.from(unallocRes.rows[0]?.total_unallocated_cost ?? "0");

    const dqCounts: Record<string, number> = {};
    for (const r of rows) dqCounts[r.data_quality] = (dqCounts[r.data_quality] ?? 0) + 1;

    return {
      view,
      date_from: dateFrom,
      date_to: dateTo,
      kpis: {
        production_quantity: 0,
        customer_revenue: Dec.ZERO.toFixed(2),
        manufacturing_cost: sumMfg.toFixed(2),
        profit_loss: Dec.ZERO.sub(sumMfg).toFixed(2),
        machine_cost_margin_pct: null,
        productive_machine_cost: sumDirect.toFixed(2),
        allocated_breakdown_cost: sumBkdn.toFixed(2),
        allocated_blockage_cost: sumBlk.toFixed(2),
        allocated_other_cost: sumOth.toFixed(2),
        unallocated_downtime_cost: sumUnalloc.toFixed(2),
        data_quality_counts: dqCounts,
      },
      cycle_bars: [],
      stale_count: rows.filter((r) => r.is_stale).length,
    };
  });
}

registerRoute(
  app,
  {
    method: "get",
    path: `${API}/dashboards/a`,
    summary: "Dashboard A — Direct cost (without downtime allocation)",
    tags: ["dashboards"],
    roles: ADMIN_ROLES,
    query: dateRangeQuerySchema,
    responses: { "200": dashboardResponseSchema },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        res.json(
          await buildDashboard(
            "A_DIRECT",
            cid,
            String(req.query.date_from ?? "2026-12-01"),
            String(req.query.date_to ?? "2026-12-31"),
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  },
  requireAuth,
  requireRoles(...ADMIN_ROLES),
);

registerRoute(
  app,
  {
    method: "get",
    path: `${API}/dashboards/b`,
    summary: "Dashboard B — Cost including allocated breakdown & blockage downtime",
    tags: ["dashboards"],
    roles: ADMIN_ROLES,
    query: dateRangeQuerySchema,
    responses: { "200": dashboardResponseSchema },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        if (!cid) {
          res.status(400).json({ detail: "Tenant company context required" });
          return;
        }
        res.json(
          await buildDashboard(
            "B_DOWNTIME_ALLOCATED",
            cid,
            String(req.query.date_from ?? "2026-12-01"),
            String(req.query.date_to ?? "2026-12-31"),
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  },
  requireAuth,
  requireRoles(...ADMIN_ROLES),
);

// ── Audit Logs (Admin / Super Admin only) ─────────────────────────────────
registerRoute(
  app,
  {
    method: "get",
    path: `${API}/audit-logs`,
    summary: "List immutable audit trail entries",
    tags: ["audit"],
    roles: ADMIN_ROLES,
    query: paginationQuerySchema,
    responses: { "200": z.record(z.string(), z.unknown()) },
    handler: async (req, res, next) => {
      try {
        const cid = req.user!.effectiveCompanyId;
        const page = Math.max(1, Number(req.query.page ?? 1));
        const pageSize = Math.min(200, Math.max(1, Number(req.query.page_size ?? 25)));
        const runQuery = async (client: import("pg").PoolClient) => {
          const countRes = await client.query<{ count: string }>(
            `SELECT COUNT(*) AS count FROM audit_logs WHERE ($1::uuid IS NULL OR company_id = $1)`,
            [cid],
          );
          const total = Number(countRes.rows[0]?.count ?? 0);
          const rows = await client.query(
            `SELECT id, company_id, actor_email, actor_role, action, entity_type, entity_id,
                    before_json, after_json, request_id, created_at
             FROM audit_logs WHERE ($1::uuid IS NULL OR company_id = $1)
             ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
            [cid, pageSize, (page - 1) * pageSize],
          );
          return {
            items: rows.rows,
            total,
            page,
            page_size: pageSize,
            total_pages: Math.max(1, Math.ceil(total / pageSize)),
          };
        };
        const data =
          req.user!.role === ROLE_SUPER_ADMIN && !cid
            ? await withPlatformTransaction(runQuery)
            : await withTenantTransaction(cid!, runQuery);
        res.json(data);
      } catch (err) {
        next(err);
      }
    },
  },
  requireAuth,
  requireRoles(...ADMIN_ROLES),
);

// ── Vertical Slice 1: Masters write/read routes ───────────────────────────
registerMasterSliceRoutes(app);
registerMasterExtendedRoutes(app);

// ── Global Error Handler ──────────────────────────────────────────────────
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error(JSON.stringify({ event: "unhandled_error", message: err.message }));
  res.status(500).json({ detail: "Internal server error" });
});

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = app.listen(config.PORT, () => {
    console.log(`CostForge v2 Node.js API listening on http://localhost:${config.PORT}${API}`);
  });

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ event: "shutdown_start", signal }));
    server.close(() => {
      void closePools().then(() => {
        console.log(JSON.stringify({ event: "shutdown_complete" }));
        process.exit(0);
      });
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
