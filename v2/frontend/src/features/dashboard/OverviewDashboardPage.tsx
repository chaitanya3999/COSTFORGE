import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  ArrowRight,
  BarChart3,
  Cpu,
  FileSpreadsheet,
  Lightbulb,
  Package,
  RefreshCw,
} from "lucide-react";

import { ErrorState, LoadingState, MetricCard, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type { Machine, PaginatedResponse } from "../../types/domain";
import { formatINR, formatPct, formatQty } from "../../utils/format";

interface DashboardKPIs {
  production_quantity: number;
  customer_revenue: string;
  manufacturing_cost: string;
  profit_loss: string;
  machine_cost_margin_pct: string | null;
  productive_machine_cost: string;
  allocated_breakdown_cost: string;
  allocated_blockage_cost: string;
  allocated_other_cost: string;
  unallocated_downtime_cost: string;
  data_quality_counts: Record<string, number>;
}

interface DashboardPayload {
  view: string;
  date_from: string;
  date_to: string;
  kpis: DashboardKPIs;
  stale_count: number;
}

interface MachineAnalyticRow {
  machine_id: string;
  machine_code: string;
  machine_name: string;
  run_count: number;
  productive_seconds: number;
  direct_cost: string;
  allocated_downtime_cost: string;
  total_cost: string;
}

export function OverviewDashboardPage() {
  const [dateFrom, setDateFrom] = useState("2026-12-01");
  const [dateTo, setDateTo] = useState("2026-12-31");
  const [dashA, setDashA] = useState<DashboardPayload | null>(null);
  const [dashB, setDashB] = useState<DashboardPayload | null>(null);
  const [machineStats, setMachineStats] = useState<MachineAnalyticRow[]>([]);
  const [machineCount, setMachineCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [recalculating, setRecalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ date_from: dateFrom, date_to: dateTo }).toString();
      const [a, b, stats, machines] = await Promise.all([
        apiRequest<DashboardPayload>(`/dashboards/a?${q}`),
        apiRequest<DashboardPayload>(`/dashboards/b?${q}`),
        apiRequest<MachineAnalyticRow[]>(`/analytics/machines?${q}`),
        apiRequest<PaginatedResponse<Machine>>("/machines?page=1&page_size=200"),
      ]);
      setDashA(a);
      setDashB(b);
      setMachineStats(stats);
      setMachineCount(machines.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load overview");
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRecalculate = async () => {
    setRecalculating(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiRequest<{
        runs_processed: number;
        downtime_records_processed: number;
      }>("/costing/recalculate", {
        method: "POST",
        body: { date_from: dateFrom, date_to: dateTo },
      });
      setNotice(
        `Recalculated ${res.runs_processed} production run(s) and ${res.downtime_records_processed} downtime record(s).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculation failed");
    } finally {
      setRecalculating(false);
    }
  };

  const deltaBA =
    dashA && dashB
      ? (Number(dashB.kpis.manufacturing_cost) - Number(dashA.kpis.manufacturing_cost)).toFixed(2)
      : "0.00";
  const profitA = dashA ? Number(dashA.kpis.profit_loss) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Manufacturing Costing &amp; Profitability Overview
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Unified view across machines, parts, setups, customers, and downtime allocation.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Date from"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            type="date"
            aria-label="Date to"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <button
            type="button"
            disabled={recalculating}
            onClick={() => void handleRecalculate()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recalculating ? "animate-spin" : ""}`} />
            {recalculating ? "Recalculating..." : "Recalculate"}
          </button>
        </div>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <LoadingState label="Loading manufacturing overview..." />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Active Machines"
              value={String(machineCount)}
              subtitle="Configured machine scope"
            />
            <MetricCard
              label="Accepted Quantity"
              value={`${formatQty(dashA?.kpis.production_quantity ?? 0)} pcs`}
              subtitle="Final routing op (no double count)"
            />
            <MetricCard
              label="Customer Revenue"
              value={formatINR(dashA?.kpis.customer_revenue ?? "0")}
              subtitle="GST-exclusive part-level rollup"
            />
            <MetricCard
              label="Direct Profit / (Loss)"
              value={formatINR(dashA?.kpis.profit_loss ?? "0")}
              subtitle={`Machine-cost margin: ${formatPct(dashA?.kpis.machine_cost_margin_pct ?? null)}`}
              tone={profitA < 0 ? "danger" : profitA > 0 ? "success" : "neutral"}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Link
              to={`/costing/direct?date_from=${dateFrom}&date_to=${dateTo}`}
              className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-sky-400 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sky-700 dark:text-sky-400">
                  <BarChart3 className="h-5 w-5" />
                  <span className="text-xs font-semibold uppercase tracking-wide">Dashboard A</span>
                </div>
                <ArrowRight className="h-4 w-4 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-sky-600" />
              </div>
              <h2 className="mt-2 text-lg font-bold text-slate-900 dark:text-white">
                Direct Cost — Without Downtime Allocation
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Is this part economical to manufacture while the machine is running?
              </p>
              <div className="mt-4 flex flex-wrap gap-6 text-sm">
                <div>
                  <p className="text-xs text-slate-500">Manufacturing Cost</p>
                  <p className="font-semibold">{formatINR(dashA?.kpis.manufacturing_cost ?? "0")}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Profit / (Loss)</p>
                  <p className="font-semibold">{formatINR(dashA?.kpis.profit_loss ?? "0")}</p>
                </div>
              </div>
            </Link>

            <Link
              to={`/costing/downtime-allocated?date_from=${dateFrom}&date_to=${dateTo}`}
              className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-teal-400 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-teal-700 dark:text-teal-400">
                  <Activity className="h-5 w-5" />
                  <span className="text-xs font-semibold uppercase tracking-wide">Dashboard B</span>
                </div>
                <ArrowRight className="h-4 w-4 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-teal-600" />
              </div>
              <h2 className="mt-2 text-lg font-bold text-slate-900 dark:text-white">
                Cost Including Downtime Allocation
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                What is the effective cost after machine breakdown and blockage?
              </p>
              <div className="mt-4 flex flex-wrap gap-6 text-sm">
                <div>
                  <p className="text-xs text-slate-500">Manufacturing Cost</p>
                  <p className="font-semibold">{formatINR(dashB?.kpis.manufacturing_cost ?? "0")}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Allocated DT (B − A)</p>
                  <p className="font-semibold">{formatINR(deltaBA)}</p>
                </div>
              </div>
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Link
              to="/masters/machines"
              className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900"
            >
              <Cpu className="h-4 w-4 text-sky-600" /> Machines &amp; Rates
            </Link>
            <Link
              to="/masters/parts"
              className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900"
            >
              <Package className="h-4 w-4 text-sky-600" /> Parts &amp; Routings
            </Link>
            <Link
              to="/production/import"
              className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900"
            >
              <FileSpreadsheet className="h-4 w-4 text-sky-600" /> Shift Production Import
            </Link>
            <Link
              to="/advisor"
              className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm font-medium hover:border-sky-300 dark:border-slate-800 dark:bg-slate-900"
            >
              <Lightbulb className="h-4 w-4 text-amber-500" /> AI Improvement Advisor
            </Link>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <h2 className="text-base font-semibold">Machine-Wise Cost Summary</h2>
              <StatusBadge tone="neutral">
                Showing {machineStats.filter((m) => m.run_count > 0).length} active with runs /{" "}
                {machineStats.length} total
              </StatusBadge>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Machine</th>
                    <th className="px-4 py-3 text-right">Runs</th>
                    <th className="px-4 py-3 text-right">Productive Min</th>
                    <th className="px-4 py-3 text-right">Direct Cost</th>
                    <th className="px-4 py-3 text-right">Allocated DT</th>
                    <th className="px-4 py-3 text-right">Total Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {machineStats.slice(0, 12).map((m) => (
                    <tr key={m.machine_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-2.5 font-medium">
                        {m.machine_code}{" "}
                        <span className="text-xs text-slate-500">· {m.machine_name}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right">{m.run_count}</td>
                      <td className="px-4 py-2.5 text-right">
                        {(m.productive_seconds / 60).toFixed(1)}
                      </td>
                      <td className="px-4 py-2.5 text-right">{formatINR(m.direct_cost)}</td>
                      <td className="px-4 py-2.5 text-right">
                        {formatINR(m.allocated_downtime_cost)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold">
                        {formatINR(m.total_cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
