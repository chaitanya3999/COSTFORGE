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

import { CostDashboardPage } from "../features/costing/CostDashboardPage";
import { ImportsPage } from "../features/imports/ImportsPage";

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

const emptyDashboard = {
  view: "A_DIRECT",
  date_from: "2026-12-01",
  date_to: "2026-12-31",
  kpis: {
    production_quantity: 0,
    customer_revenue: "0.00",
    manufacturing_cost: "0.00",
    profit_loss: "0.00",
    machine_cost_margin_pct: null,
    productive_machine_cost: "0.00",
    allocated_breakdown_cost: "0.00",
    allocated_blockage_cost: "0.00",
    allocated_other_cost: "0.00",
    unallocated_downtime_cost: "0.00",
    data_quality_counts: {},
  },
  cycle_bars: [],
  stale_count: 0,
};

describe("Imports & Dashboards A/B — Loading, Empty, Error, 403 & Disabled Missing Controls", () => {
  it("ImportsPage renders loading then empty state and no hardcoded Dec 2026 label", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 25 });

    const { container } = render(
      <MemoryRouter>
        <ImportsPage />
      </MemoryRouter>,
    );

    expect(screen.getByText(/Loading import history/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/No imports yet/i)).toBeInTheDocument());
    expect(container.textContent).not.toMatch(/Recalculate Dec 2026/i);
  });

  it("ImportsPage renders error state cleanly on API failure", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockRejectedValueOnce(new Error("Import history unavailable"));

    render(
      <MemoryRouter>
        <ImportsPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/Import history unavailable/i)).toBeInTheDocument());
  });

  it("CostDashboardPage (A) shows empty chart state and disables missing Export (Slice 5) button", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockImplementation((path: string) => {
      if (path.startsWith("/dashboards/a")) return Promise.resolve(emptyDashboard);
      if (path.startsWith("/analytics/machines")) return Promise.resolve([]);
      return Promise.reject(new Error(`Unexpected: ${path}`));
    });

    render(
      <MemoryRouter>
        <CostDashboardPage mode="a" />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/No cycle-time bars yet/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /Export \(Slice 5\)/i })).toBeDisabled();
  });

  it("CostDashboardPage (B) renders 403 error state for forbidden access", async () => {
    mockUseAuth.mockReturnValue(adminUser);
    mockApiRequest.mockRejectedValue(new Error("Forbidden"));

    render(
      <MemoryRouter>
        <CostDashboardPage mode="b" />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/Forbidden/i)).toBeInTheDocument());
  });
});
