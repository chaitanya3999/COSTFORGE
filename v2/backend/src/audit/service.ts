import type { PoolClient } from "pg";

import type { AuthenticatedUser } from "../auth/rbac.ts";

export async function writeAuditLog(
  client: PoolClient,
  params: {
    companyId: string | null;
    actor: AuthenticatedUser | null;
    actorEmail?: string;
    actorRole?: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    requestId?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs
       (id, company_id, actor_user_id, actor_email, actor_role, action, entity_type, entity_id, before_json, after_json, request_id, created_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
    [
      params.companyId,
      params.actor?.id ?? null,
      params.actor?.email ?? params.actorEmail ?? "system",
      params.actor?.role ?? params.actorRole ?? "system",
      params.action,
      params.entityType,
      params.entityId ?? null,
      params.before ? JSON.stringify(params.before) : null,
      params.after ? JSON.stringify(params.after) : null,
      params.requestId ?? null,
    ],
  );
}
