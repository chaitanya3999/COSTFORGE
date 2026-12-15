import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  BarChart3,
  Building2,
  Clock,
  Cpu,
  FileSpreadsheet,
  KeyRound,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  Menu,
  Moon,
  Package,
  Settings,
  ShieldCheck,
  Sun,
  Tag,
  Users,
  X,
} from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { useTheme } from "../../app/providers/ThemeProvider";
import { Modal } from "../common/Modal";
import { apiRequest, getActiveCompanyId, setActiveCompanyId } from "../../services/apiClient";

interface TenantOption {
  id: string;
  code: string;
  legal_name: string;
  is_active: boolean;
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: "/dashboard", label: "Overview", icon: LayoutDashboard, adminOnly: true },
  { to: "/costing/direct", label: "Dashboard A (Direct)", icon: BarChart3, adminOnly: true },
  {
    to: "/costing/downtime-allocated",
    label: "Dashboard B (Downtime)",
    icon: Activity,
    adminOnly: true,
  },
  { to: "/advisor", label: "AI Advisor", icon: Lightbulb, adminOnly: true },
  { to: "/masters/machines", label: "Machines & Rates", icon: Cpu },
  { to: "/masters/parts", label: "Parts & Routings", icon: Package },
  { to: "/masters/shifts", label: "Shifts", icon: Clock },
  { to: "/masters/reasons", label: "Reason Codes", icon: Tag },
  { to: "/masters/customers", label: "Customers & Prices", icon: Users, adminOnly: true },
  { to: "/production/import", label: "Shift Imports", icon: FileSpreadsheet },
  { to: "/platform/companies", label: "Companies", icon: Building2, superAdminOnly: true },
  { to: "/administration/users", label: "Team & Roles", icon: Users, adminOnly: true },
  { to: "/administration/audit", label: "Audit Trail", icon: ShieldCheck, adminOnly: true },
  { to: "/settings/company", label: "Company Settings", icon: Settings, adminOnly: true },
];

export function AppLayout() {
  const { user, logout, isAdmin } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [companies, setCompanies] = useState<TenantOption[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(getActiveCompanyId() ?? "");
  const [pwOpen, setPwOpen] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [nextPw, setNextPw] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);

  const isSuperAdmin = user?.role === "owner_super_admin";

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    try {
      await apiRequest("/auth/change-password", {
        method: "POST",
        body: { current_password: curPw, new_password: nextPw },
      });
      setPwMsg("Password updated successfully.");
      setCurPw("");
      setNextPw("");
    } catch (err) {
      setPwMsg(err instanceof Error ? err.message : "Failed to update password");
    }
  };

  useEffect(() => {
    if (!isSuperAdmin) return;
    void apiRequest<TenantOption[]>("/platform/companies")
      .then((list) => setCompanies(list))
      .catch(() => setCompanies([]));
  }, [isSuperAdmin]);

  const handleSelectCompany = (id: string) => {
    setSelectedCompanyId(id);
    setActiveCompanyId(id || null);
  };

  const handleLogout = async () => {
    setActiveCompanyId(null);
    setSelectedCompanyId("");
    await logout();
  };

  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.superAdminOnly) return isSuperAdmin;
    return !item.adminOnly || isAdmin;
  });

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5 dark:border-slate-800">
        <div>
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
            Cost<span className="text-sky-600 dark:text-sky-400">Forge</span>
          </span>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">Costing & Profitability</p>
        </div>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation menu"
          className="rounded-md p-1.5 text-slate-500 lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
      <nav aria-label="Main navigation" className="flex-1 space-y-1 overflow-y-auto p-3">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? "bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
      <div className="border-t border-slate-200 p-3 text-xs dark:border-slate-800">
        <p className="truncate font-semibold text-slate-800 dark:text-slate-200">{user?.name}</p>
        <p className="truncate text-slate-500 dark:text-slate-400">{user?.role}</p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:block">
        {sidebarContent}
      </aside>
      {mobileOpen ? (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative z-50 w-64 bg-white dark:bg-slate-900">{sidebarContent}</aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900 lg:px-6">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          {isSuperAdmin ? (
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <label className="sr-only" htmlFor="company-switcher">
                Select tenant company
              </label>
              <select
                id="company-switcher"
                value={selectedCompanyId}
                onChange={(e) => handleSelectCompany(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                <option value="">Select company...</option>
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.legal_name} ({c.code})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="hidden sm:block" />
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { setPwMsg(null); setPwOpen(true); }}
              aria-label="Change password"
              title="Change password"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <KeyRound className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 lg:p-6">
          {isSuperAdmin && !selectedCompanyId ? (
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-6 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
              Select a tenant company from the header dropdown to inspect its dashboards, masters,
              imports, and audit logs.
            </div>
          ) : (
            <Outlet key={selectedCompanyId || "default"} />
          )}
        </main>
      </div>
      <Modal open={pwOpen} title="Change Password" onClose={() => setPwOpen(false)}>
        <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4">
          {pwMsg ? <p className="text-xs font-medium text-sky-700 dark:text-sky-300">{pwMsg}</p> : null}
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="cp-cur">Current Password</label>
            <input id="cp-cur" type="password" required value={curPw} onChange={(e) => setCurPw(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="cp-new">New Password (min 10 chars)</label>
            <input id="cp-new" type="password" minLength={10} required value={nextPw} onChange={(e) => setNextPw(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPwOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Close</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Update Password</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
