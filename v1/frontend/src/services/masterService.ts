import type {
  AuditLogEntry,
  CompanySettings,
  Customer,
  CustomerPrice,
  CycleTimeStandard,
  Machine,
  MachineRate,
  PaginatedResponse,
  Part,
  RoutingOperation,
  ShiftDefinition,
  TokenResponse,
  UserProfile,
  WorkCentre,
} from "../types/domain";
import { apiRequest } from "./apiClient";

export const authService = {
  login: (email: string, password: string) =>
    apiRequest<TokenResponse>("/auth/login", {
      method: "POST",
      body: { email, password },
      skipAuthRefresh: true,
    }),
  refresh: () => apiRequest<TokenResponse>("/auth/refresh", { method: "POST", skipAuthRefresh: true }),
  logout: () => apiRequest<void>("/auth/logout", { method: "POST", skipAuthRefresh: true }),
  me: () => apiRequest<UserProfile>("/auth/me"),
};

export const masterService = {
  listWorkCentres: () => apiRequest<WorkCentre[]>("/work-centres"),
  listMachines: (page = 1, pageSize = 25, search = "") => {
    const q = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (search.trim()) q.set("search", search.trim());
    return apiRequest<PaginatedResponse<Machine>>(`/machines?${q.toString()}`);
  },
  createMachine: (payload: { work_centre_id: string; code: string; name: string; status: string }) =>
    apiRequest<Machine>("/machines", { method: "POST", body: payload }),
  softDeleteMachine: (machineId: string) =>
    apiRequest<void>(`/machines/${machineId}`, { method: "DELETE" }),
  listMachineRates: (machineId: string) => apiRequest<MachineRate[]>(`/machines/${machineId}/rates`),
  createMachineRate: (
    machineId: string,
    payload: {
      hourly_rate: string;
      effective_from: string;
      effective_to?: string | null;
      includes_downtime_allowance: boolean;
      rate_inclusions_note: string;
    },
  ) => apiRequest<MachineRate>(`/machines/${machineId}/rates`, { method: "POST", body: payload }),
  listCustomers: (page = 1, pageSize = 25, search = "") => {
    const q = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (search.trim()) q.set("search", search.trim());
    return apiRequest<PaginatedResponse<Customer>>(`/customers?${q.toString()}`);
  },
  createCustomer: (payload: { code: string; name: string; contact_email?: string }) =>
    apiRequest<Customer>("/customers", { method: "POST", body: payload }),
  listCustomerPrices: (partId?: string) => {
    const q = partId ? `?part_id=${encodeURIComponent(partId)}` : "";
    return apiRequest<CustomerPrice[]>(`/customer-prices${q}`);
  },
  listParts: (page = 1, pageSize = 25, search = "") => {
    const q = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (search.trim()) q.set("search", search.trim());
    return apiRequest<PaginatedResponse<Part>>(`/parts?${q.toString()}`);
  },
  createPart: (payload: { customer_id: string; code: string; name: string; unit_of_measure: string }) =>
    apiRequest<Part>("/parts", { method: "POST", body: payload }),
  listPartRoutings: (partId: string) => apiRequest<RoutingOperation[]>(`/parts/${partId}/routings`),
  listCycleStandards: (routingId: string) =>
    apiRequest<CycleTimeStandard[]>(`/routings/${routingId}/cycle-standards`),
  listShifts: () => apiRequest<ShiftDefinition[]>("/shifts"),
  getCompanySettings: () => apiRequest<CompanySettings>("/company/settings"),
  updateCompanySettings: (payload: Partial<CompanySettings>) =>
    apiRequest<CompanySettings>("/company/settings", { method: "PATCH", body: payload }),
  listAuditLogs: (page = 1, pageSize = 25) =>
    apiRequest<PaginatedResponse<AuditLogEntry>>(`/audit-logs?page=${page}&page_size=${pageSize}`),
};
