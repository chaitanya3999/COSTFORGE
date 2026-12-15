import { Navigate, Route, Routes } from "react-router-dom";

import { useAuth } from "./providers/AuthProvider";
import { AppLayout } from "../components/layout/AppLayout";
import { LoadingState } from "../components/common/Primitives";
import { LoginPage } from "../features/auth/LoginPage";
import { CompanySettingsPage } from "../features/company-settings/CompanySettingsPage";
import { CostDashboardPage } from "../features/costing/CostDashboardPage";
import { MachinesPage } from "../features/masters/MachinesPage";

function PlaceholderPage({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900">
      <h1 className="text-xl font-bold text-slate-900 dark:text-white">{title}</h1>
      <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState label="Checking session..." />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

export function AppRouter() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Navigate to="/masters/machines" replace />} />
        <Route
          path="dashboard"
          element={
            <PlaceholderPage
              title="Overview Dashboard"
              subtitle="Scheduled for Phase 3 (live API-backed KPIs, machine-cost margin, and drill-downs)."
            />
          }
        />
        <Route path="costing/direct" element={<CostDashboardPage mode="a" />} />
        <Route path="costing/downtime-allocated" element={<CostDashboardPage mode="b" />} />
        <Route path="masters/machines" element={<MachinesPage />} />
        <Route
          path="masters/parts"
          element={
            <PlaceholderPage
              title="Parts & Multi-Setup Routings"
              subtitle="Backend endpoints live (/api/v1/parts, /routings, /cycle-standards). Full UI builder in next iteration."
            />
          }
        />
        <Route
          path="masters/customers"
          element={
            <PlaceholderPage
              title="Customers & Effective-Dated Prices"
              subtitle="Backend endpoints live (/api/v1/customers, /customer-prices, strictly 403 for production_user)."
            />
          }
        />
        <Route
          path="production/import"
          element={
            <PlaceholderPage
              title="Shift Production & Downtime Import"
              subtitle="Scheduled for Phase 1c (preview, magic-byte & zip-bomb validation, void/correct-batch)."
            />
          }
        />
        <Route
          path="advisor"
          element={
            <PlaceholderPage
              title="AI Improvement Advisor"
              subtitle="Scheduled for Phase 4 (deterministic rule engine, deduplication, Assign → Verify)."
            />
          }
        />
        <Route
          path="administration/audit"
          element={
            <PlaceholderPage
              title="Audit Trail"
              subtitle="Backend append-only /api/v1/audit-logs API live (DB trigger enforced)."
            />
          }
        />
        <Route path="settings/company" element={<CompanySettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/masters/machines" replace />} />
    </Routes>
  );
}
