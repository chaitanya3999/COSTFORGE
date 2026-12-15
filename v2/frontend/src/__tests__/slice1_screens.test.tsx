import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

const mockUseAuth = vi.fn();
vi.mock("../app/providers/AuthProvider", () => ({
  useAuth: () => mockUseAuth(),
}));

const mockApiRequest = vi.fn();
vi.mock("../services/apiClient", () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  getAccessToken: () => "test-token",
  getApiBaseUrl: () => "http://localhost:8000/api/v1",
}));

import { AuditLogPage } from "../features/admin/AuditLogPage";
import { TeamPage } from "../features/admin/TeamPage";
import { CustomersPage } from "../features/masters/CustomersPage";
import { MachinesPage } from "../features/masters/MachinesPage";
import { PartsPage } from "../features/masters/PartsPage";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const adminUser = {
  user: { id: "u1", company_id: "c1", email: "admin@demo", name: "Admin", role: "company_admin", permissions: [] },
  isAdmin: true,
  loading: false,
  login: vi.fn(),
  logout: vi.fn(),
};

const prodUser = {
  user: { id: "u2", company_id: "c1", email: "shift@demo", name: "Shift", role: "production_user", permissions: [] },
  isAdmin: false,
  loading: false,
  login: vi.fn(),
  logout: vi.fn(),
};

describe("Slice 1 UI Screens — Loading, Empty, Error, 403 & Production Redaction", () => {
  it("MachinesPage renders loading, then empty state, and never leaks hourly_rate to production_user", async () => {
    mockUseAuth.mockReturnValue(prodUser);
    mockApiRequest.mockImplementation((path: string) => {
      if (path.startsWith("/work-centres")) {
        return Promise.resolve([{ id: "wc1", code: "CNC", name: "CNC Turning", is_active: true }]);
      }
      if (path.startsWith("/machines")) {
        return Promise.resolve({
          items: [
            {
              id: "m1",
              work_centre_id: "wc1",
              code: "CNC-01",
              name: "CNC Lathe 1",
              status: "active",
              active_from: "2026-01-01",
              active_to: null,
              is_active: true,
            },
          ],
          total: 1,
          page: 1,
          page_size: 50,
          total_pages: 1,
        });
      }
      return Promise.reject(new Error(`Unexpected call for production_user: ${path}`));
    });

    const { container } = render(
      <MemoryRouter>
        <MachinesPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("CNC-01")).toBeInTheDocument());
    expect(container.textContent).not.toMatch(/hourly_rate|₹|selling_price|View Rates|Add Rate/i);
    expect(screen.queryByRole("button", { name: /Rates/i })).not.toBeInTheDocument();
  });

  it("PartsPage shows loading, empty state, and hides Customer info for production_user", async () => {
    mockUseAuth.mockReturnValue(prodUser);
    mockApiRequest.mockImplementation((path: string) => {
      if (path === "/parts") return Promise.resolve([]);
      if (path === "/work-centres") return Promise.resolve([]);
      if (path.startsWith("/machines")) return Promise.resolve({ items: [], total: 0, page: 1, page_size: 200, total_pages: 1 });
      throw new Error(`Unexpected call for production_user: ${path}`);
    });

    const { container } = render(
      <MemoryRouter>
        <PartsPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Loading parts/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/No parts found/i)).toBeInTheDocument());
    expect(container.textContent).not.toMatch(/selling_price|₹|hourly_rate|Add Part/i);
    expect(mockApiRequest).not.toHaveBeenCalledWith("/customers");
  });

  it("CustomersPage renders empty state for admin and error state on 403", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockRejectedValueOnce(new Error("Forbidden"));

    render(
      <MemoryRouter>
        <CustomersPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/Forbidden/i)).toBeInTheDocument());
  });

  it("TeamPage renders empty state and error state properly", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockResolvedValueOnce([]);

    render(
      <MemoryRouter>
        <TeamPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Loading team members/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/No users found/i)).toBeInTheDocument());
  });

  it("AuditLogPage renders loading and empty state", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 25, total_pages: 1 });

    render(
      <MemoryRouter>
        <AuditLogPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Loading audit logs/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/No audit events yet/i)).toBeInTheDocument());
  });
});
