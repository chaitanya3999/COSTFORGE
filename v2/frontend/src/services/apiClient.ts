/**
 * Shared typed API client.
 * Access JWT lives strictly in memory (never localStorage).
 * Refresh token is stored in an HttpOnly cookie managed by the backend.
 */

const BASE_URL =
  (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "http://localhost:8000/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

let inMemoryAccessToken: string | null = null;
let activeCompanyId: string | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setActiveCompanyId(companyId: string | null): void {
  activeCompanyId = companyId;
}

export function getActiveCompanyId(): string | null {
  return activeCompanyId;
}

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  skipAuthRefresh?: boolean;
}

async function parseErrorDetail(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { detail?: string };
    return data.detail ?? `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, headers, skipAuthRefresh = false, ...rest } = options;
  const reqHeaders = new Headers(headers);

  if (inMemoryAccessToken) {
    reqHeaders.set("Authorization", `Bearer ${inMemoryAccessToken}`);
  }
  if (activeCompanyId) {
    reqHeaders.set("X-Company-Id", activeCompanyId);
  }
  let serializedBody: BodyInit | undefined;
  if (body instanceof FormData) {
    serializedBody = body;
  } else if (body !== undefined) {
    reqHeaders.set("Content-Type", "application/json");
    serializedBody = JSON.stringify(body);
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...rest,
    headers: reqHeaders,
    body: serializedBody,
    credentials: "include",
  });

  if (res.status === 401 && !skipAuthRefresh && path !== "/auth/refresh" && path !== "/auth/login") {
    const refreshRes = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    if (refreshRes.ok) {
      const refreshed = (await refreshRes.json()) as { access_token: string };
      setAccessToken(refreshed.access_token);
      return apiRequest<T>(path, { ...options, skipAuthRefresh: true });
    }
    setAccessToken(null);
  }

  if (!res.ok) {
    throw new ApiError(res.status, await parseErrorDetail(res));
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export function getApiBaseUrl(): string {
  return BASE_URL;
}
