/**
 * Strict Origin / CSRF check for cookie-authenticated endpoints (e.g. POST /api/v1/auth/refresh).
 * Rejects missing Origin when requireOrigin=true (prod/strict mode) and any Origin not in allowlist.
 */

export interface OriginCheckResult {
  allowed: boolean;
  reason: "valid" | "missing_origin" | "disallowed_origin";
}

export function checkRefreshOrigin(
  origin: string | undefined,
  allowedOrigins: string[],
  requireOrigin: boolean,
): OriginCheckResult {
  if (!origin || origin.trim() === "") {
    return requireOrigin
      ? { allowed: false, reason: "missing_origin" }
      : { allowed: true, reason: "valid" };
  }
  const norm = origin.trim();
  if (!allowedOrigins.includes(norm)) {
    return { allowed: false, reason: "disallowed_origin" };
  }
  return { allowed: true, reason: "valid" };
}
