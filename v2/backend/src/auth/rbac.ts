import type { NextFunction, Request, Response } from "express";

import { platformPool } from "../db.ts";
import { verifyAccessToken } from "./security.ts";

export const ROLE_SUPER_ADMIN = "owner_super_admin";
export const ROLE_COMPANY_ADMIN = "company_admin";
export const ROLE_PRODUCTION_USER = "production_user";

export const FORBIDDEN_FINANCIAL_KEYS = new Set<string>([
  "hourly_rate",
  "hourly_rate_used",
  "selling_price",
  "selling_price_excl_gst",
  "revenue",
  "profit",
  "profit_loss",
  "profit_loss_direct",
  "profit_loss_with_downtime",
  "margin",
  "margin_pct",
  "machine_cost_margin_pct",
  "batch_direct_cost",
  "batch_total_cost",
  "allocated_breakdown_cost",
  "allocated_blockage_cost",
  "allocated_other_cost",
  "allocated_downtime_total",
  "standard_cost_per_piece",
  "actual_direct_cost_per_piece",
  "saleable_cost_per_piece",
  "estimated_opportunity_note",
  "scrap_value",
  "material_cost",
  "rework_pool_cost",
  "unallocated_cost",
  "manufacturing_cost",
]);

export interface AuthenticatedUser {
  id: string;
  companyId: string | null;
  effectiveCompanyId: string | null;
  email: string;
  name: string;
  role: string;
  permissions: string[];
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      requestId?: string;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.toLowerCase().startsWith("bearer ")) {
    res.status(401).json({ detail: "Authentication required" });
    return;
  }
  const token = header.slice(7).trim();
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    res.status(401).json({ detail: "Invalid or expired access token" });
    return;
  }

  try {
    // Per-request is_active & soft-delete check against PostgreSQL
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
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1`,
      [payload.sub],
    );
    const row = userRes.rows[0];
    if (!row || !row.is_active || row.deleted_at !== null) {
      res.status(401).json({ detail: "User account is inactive or removed" });
      return;
    }

    const permRes = await platformPool.query<{ code: string }>(
      `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       JOIN roles r ON r.id = rp.role_id
       WHERE r.code = $1`,
      [row.role_code],
    );

    const xCompanyId = req.headers["x-company-id"];
    const effectiveCompanyId =
      row.role_code === ROLE_SUPER_ADMIN && typeof xCompanyId === "string" && xCompanyId.trim()
        ? xCompanyId.trim()
        : row.company_id;
    // Gate 1: NO default-company fallback. Super Admin must explicitly pass X-Company-Id.

    req.user = {
      id: row.id,
      companyId: row.company_id,
      effectiveCompanyId,
      email: row.email,
      name: row.name,
      role: row.role_code,
      permissions: permRes.rows.map((p) => p.code),
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRoles(...allowed: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user || !allowed.includes(req.user.role)) {
      res.status(403).json({ detail: "Insufficient role permissions for this resource" });
      return;
    }
    next();
  };
}

export function findForbiddenFinancialKeys(payload: unknown, path = "$"): string[] {
  const leaks: string[] = [];
  if (Array.isArray(payload)) {
    payload.forEach((item, idx) => {
      leaks.push(...findForbiddenFinancialKeys(item, `${path}[${idx}]`));
    });
  } else if (payload !== null && typeof payload === "object") {
    for (const [k, v] of Object.entries(payload)) {
      const cur = `${path}.${k}`;
      if (FORBIDDEN_FINANCIAL_KEYS.has(k)) leaks.push(cur);
      leaks.push(...findForbiddenFinancialKeys(v, cur));
    }
  }
  return leaks;
}

export function redactForProductionUser<T>(payload: T): T {
  if (Array.isArray(payload)) {
    return payload.map((item) => redactForProductionUser(item)) as unknown as T;
  }
  if (payload !== null && typeof payload === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (FORBIDDEN_FINANCIAL_KEYS.has(k)) continue;
      out[k] = redactForProductionUser(v);
    }
    return out as T;
  }
  return payload;
}
