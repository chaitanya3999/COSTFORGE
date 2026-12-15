import { Navigate, Route, Routes } from "react-router-dom";

import { useAuth } from "./providers/AuthProvider";
import { AppLayout } from "../components/layout/AppLayout";
import { LoadingState } from "../components/common/Primitives";
import { AuditLogPage } from "../features/admin/AuditLogPage";
import { CompaniesPage } from "../features/admin/CompaniesPage";
import { TeamPage } from "../features/admin/TeamPage";
import { AdvisorPage } from "../features/advisor/AdvisorPage";
import { LoginPage } from "../features/auth/LoginPage";
import { CompanySettingsPage } from "../features/company-settings/CompanySettingsPage";
import { CostDashboardPage } from "../features/costing/CostDashboardPage";
import { OverviewDashboardPage } from "../features/dashboard/OverviewDashboardPage";
import { ImportsPage } from "../features/imports/ImportsPage";
import { CustomersPage } from "../features/masters/CustomersPage";
import { MachinesPage } from "../features/masters/MachinesPage";
import { PartsPage } from "../features/masters/PartsPage";
import { ReasonsPage } from "../features/masters/ReasonsPage";
import { ShiftsPage } from "../features/masters/ShiftsPage";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState label="Checking session..." />;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function DefaultRedirect() {
  const { isAdmin } = useAuth();
  return <Navigate to={isAdmin ? "/dashboard" : "/production/import"} replace />;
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
        <Route index element={<DefaultRedirect />} />
        <Route path="dashboard" element={<OverviewDashboardPage />} />
        <Route path="costing/direct" element={<CostDashboardPage mode="a" />} />
        <Route path="costing/downtime-allocated" element={<CostDashboardPage mode="b" />} />
        <Route path="masters/machines" element={<MachinesPage />} />
        <Route path="masters/parts" element={<PartsPage />} />
        <Route path="masters/shifts" element={<ShiftsPage />} />
        <Route path="masters/reasons" element={<ReasonsPage />} />
        <Route path="masters/customers" element={<CustomersPage />} />
        <Route path="production/import" element={<ImportsPage />} />
        <Route path="advisor" element={<AdvisorPage />} />
        <Route path="platform/companies" element={<CompaniesPage />} />
        <Route path="administration/users" element={<TeamPage />} />
        <Route path="administration/audit" element={<AuditLogPage />} />
        <Route path="settings/company" element={<CompanySettingsPage />} />
      </Route>
      <Route path="*" element={<DefaultRedirect />} />
    </Routes>
  );
}
