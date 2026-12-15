import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  BarChart3,
  Cpu,
  FileSpreadsheet,
  LayoutDashboard,
  Lightbulb,
  LogOut,
  Menu,
  Moon,
  Package,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  X,
} from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { useTheme } from "../../app/providers/ThemeProvider";

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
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
  { to: "/masters/customers", label: "Customers & Prices", icon: Users, adminOnly: true },
  { to: "/production/import", label: "Shift Imports", icon: FileSpreadsheet },
  { to: "/administration/audit", label: "Audit Trail", icon: ShieldCheck, adminOnly: true },
  { to: "/settings/company", label: "Company Settings", icon: Settings, adminOnly: true },
];

export function AppLayout() {
  const { user, logout, isAdmin } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);

  const visibleItems = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);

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
          <div className="hidden text-xs font-medium text-amber-700 dark:text-amber-300 sm:block">
            Illustrative demo values are labelled clearly until pilot data is reconciled.
          </div>
          <div className="flex items-center gap-2">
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
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
