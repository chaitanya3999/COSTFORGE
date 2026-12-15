import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download, Info, Lightbulb, RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { Modal } from "../../components/common/Modal";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  MetricCard,
  StatusBadge,
} from "../../components/common/Primitives";
import { apiRequest, getAccessToken, getApiBaseUrl } from "../../services/apiClient";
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

interface CycleBar {
  setup_code: string;
  part_code: string;
  standard_cycle_sec: string;
  actual_cycle_sec: string;
  variance_pct: string | null;
}

interface DashboardPayload {
  view: string;
  date_from: string;
  date_to: string;
  kpis: DashboardKPIs;
  cycle_bars: CycleBar[];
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

function getPresetRange(preset: "day" | "week" | "month" | "quarter"): [string, string] {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  if (preset === "day") {
    const s = fmt(now);
    return [s, s];
  }
  if (preset === "week") {
    const start = new Date(now);
    start.setDate(now.getDate() - 6);
    return [fmt(start), fmt(now)];
  }
  if (preset === "month") {
    return [fmt(new Date(y, m, 1)), fmt(new Date(y, m + 1, 0))];
  }
  const qStart = Math.floor(m / 3) * 3;
  return [fmt(new Date(y, qStart, 1)), fmt(new Date(y, qStart + 3, 0))];
}

export function CostDashboardPage({ mode }: { mode: "a" | "b" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const dateFrom = searchParams.get("date_from") ?? "2026-12-01";
  const dateTo = searchParams.get("date_to") ?? "2026-12-31";
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [machines, setMachines] = useState<MachineAnalyticRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [recalculating, setRecalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [explainOpen, setExplainOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
      const [res, mRows] = await Promise.all([
        apiRequest<DashboardPayload>(`/dashboards/${mode}?${q.toString()}`),
        apiRequest<MachineAnalyticRow[]>(`/analytics/machines?${q.toString()}`),
      ]);
      setData(res);
      setMachines(mRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }, [mode, dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDate = (key: "date_from" | "date_to", val: string) => {
    const next = new URLSearchParams(searchParams);
    next.set(key, val);
    setSearchParams(next);
  };

  const applyPreset = (preset: "day" | "week" | "month" | "quarter") => {
    const [from, to] = getPresetRange(preset);
    const next = new URLSearchParams(searchParams);
    next.set("date_from", from);
    next.set("date_to", to);
    setSearchParams(next);
  };

  const handleRecalculate = async () => {
    setRecalculating(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiRequest<{ runs_processed: number; downtime_records_processed: number }>(
        "/costing/recalculate",
        { method: "POST", body: { date_from: dateFrom, date_to: dateTo } },
      );
      setNotice(
        `Recalculated ${res.runs_processed} run(s) and ${res.downtime_records_processed} downtime entry(s).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculation failed");
    } finally {
      setRecalculating(false);
    }
  };

  const title =
    mode === "a"
      ? "Dashboard A — Direct Cost (Without Downtime)"
      : "Dashboard B — Cost Including Downtime Allocation";
  const question =
    mode === "a"
      ? "Is this part economical to manufacture while the machine is running?"
      : "What is the effective cost after machine breakdown and blockage downtime?";

  const profitNum = data ? Number(data.kpis.profit_loss) : 0;
  const chartData = (data?.cycle_bars ?? []).map((b) => ({
    label: `${b.part_code} · ${b.setup_code}`,
    Standard: Number(b.standard_cycle_sec),
    Actual: Number(b.actual_cycle_sec),
  }));

  const drivers = data
    ? [
        {
          label: "Productive machine cost",
          value: Number(data.kpis.productive_machine_cost),
          color: "bg-sky-600",
        },
        ...(mode === "b"
          ? [
              {
                label: "Breakdown allocation",
                value: Number(data.kpis.allocated_breakdown_cost),
                color: "bg-amber-500",
              },
              {
                label: "Blockage allocation",
                value: Number(data.kpis.allocated_blockage_cost),
                color: "bg-orange-500",
              },
              {
                label: "Other allocation",
                value: Number(data.kpis.allocated_other_cost),
                color: "bg-slate-500",
              },
            ]
          : []),
        {
          label: "Unallocated downtime (separate)",
          value: Number(data.kpis.unallocated_downtime_cost),
          color: "bg-rose-500",
        },
      ]
    : [];
  const maxDriver = Math.max(1, ...drivers.map((d) => d.value));

  const handleExportCsv = async () => {
    setError(null);
    try {
      const token = getAccessToken();
      const url = `${getApiBaseUrl()}/reports/export?view=${mode}&date_from=${encodeURIComponent(
        dateFrom,
      )}&date_to=${encodeURIComponent(dateTo)}`;
      const res = await fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = `costforge_dashboard_${mode}_${dateFrom}_${dateTo}.csv`;
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to export CSV");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{title}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{question}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700">
            {(["day", "week", "month", "quarter"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => applyPreset(p)}
                className="border-r border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium capitalize text-slate-600 last:border-r-0 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {p}
              </button>
            ))}
          </div>
          <input
            id="df"
            type="date"
            aria-label="Date from"
            value={dateFrom}
            onChange={(e) => updateDate("date_from", e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <input
            id="dt"
            type="date"
            aria-label="Date to"
            value={dateTo}
            onChange={(e) => updateDate("date_to", e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <button
            type="button"
            disabled={recalculating}
            onClick={() => void handleRecalculate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-600 px-3 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-60 dark:text-sky-300 dark:hover:bg-sky-950/50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recalculating ? "animate-spin" : ""}`} />
            Recalculate
          </button>
          <button
            type="button"
            onClick={() => setExplainOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" /> Explain
          </button>
          <button
            type="button"
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
          </button>
        </div>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}

      {data && data.stale_count > 0 ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {data.stale_count} costing result(s) are marked stale due to back-dated master edits. Run
          Recalculate to refresh.
        </div>
      ) : null}

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading ? (
        <LoadingState label="Computing profitability dashboard..." />
      ) : !data ? (
        <EmptyState title="No data" description="Import shift production data to see profitability." />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Production Quantity"
              value={`${formatQty(data.kpis.production_quantity)} pcs`}
              subtitle="Final routing operation only"
            />
            <MetricCard
              label="Customer Revenue"
              value={formatINR(data.kpis.customer_revenue)}
              subtitle="GST-exclusive part-level rollup"
            />
            <MetricCard
              label="Manufacturing Cost"
              value={formatINR(data.kpis.manufacturing_cost)}
              subtitle={mode === "a" ? "Downtime excluded" : "Includes allocated downtime"}
            />
            <MetricCard
              label="Profit / (Loss)"
              value={formatINR(data.kpis.profit_loss)}
              subtitle={`Machine-cost margin: ${formatPct(data.kpis.machine_cost_margin_pct)}`}
              tone={profitNum < 0 ? "danger" : profitNum > 0 ? "success" : "neutral"}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-slate-500">Data quality:</span>
            <StatusBadge tone="success">
              Actual: {data.kpis.data_quality_counts.actual ?? 0}
            </StatusBadge>
            <StatusBadge tone="warning">
              Estimated: {data.kpis.data_quality_counts.estimated ?? 0}
            </StatusBadge>
            <StatusBadge tone="danger">
              Incomplete: {data.kpis.data_quality_counts.incomplete ?? 0}
            </StatusBadge>
            <StatusBadge tone="neutral">
              Unallocated DT: {formatINR(data.kpis.unallocated_downtime_cost)}
            </StatusBadge>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold">Standard vs Actual Cycle Time</h2>
                <span className="text-[11px] text-slate-500">Grey = standard · Blue = actual</span>
              </div>
              {chartData.length === 0 ? (
                <EmptyState
                  title="No cycle-time bars yet"
                  description="Commit shift production entries and run Recalculate."
                />
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" opacity={0.3} />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis unit="s" tick={{ fontSize: 11 }} />
                      <Tooltip />
                      <Legend />
                      <Bar dataKey="Standard" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="Actual" fill="#0284c7" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-1 text-base font-semibold">Cost &amp; Performance Drivers</h2>
              <p className="mb-4 text-xs text-slate-500">
                {mode === "a"
                  ? "Direct cost view, downtime excluded from part cost"
                  : "Cost composition including allocated breakdown & blockage"}
              </p>
              <div className="space-y-4">
                {drivers.map((d) => (
                  <div key={d.label} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {d.label}
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {formatINR(d.value.toFixed(2))}
                      </span>
                    </div>
                    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${d.color}`}
                        style={{ width: `${Math.min(100, (d.value / maxDriver) * 100)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 dark:border-sky-900 dark:bg-sky-950/40">
            <div className="flex items-start gap-3">
              <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-sky-700 dark:text-sky-400" />
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-sky-800 dark:text-sky-300">
                  AI Improvement Advisor
                </p>
                <p className="mt-0.5 text-sm text-sky-900 dark:text-sky-200">
                  Deterministic rule checks separate confirmed findings from hypotheses and link
                  every recommendation back to source metrics.
                </p>
              </div>
            </div>
            <Link
              to="/advisor"
              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              Open Advisor
            </Link>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-5 py-4 dark:border-slate-800">
              <h2 className="text-base font-semibold">Machine-Wise Breakdown</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Machine</th>
                    <th className="px-4 py-3 text-right">Runs</th>
                    <th className="px-4 py-3 text-right">Productive Min</th>
                    <th className="px-4 py-3 text-right">Direct Cost</th>
                    {mode === "b" ? (
                      <th className="px-4 py-3 text-right">Allocated DT</th>
                    ) : null}
                    <th className="px-4 py-3 text-right">Total Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {machines.map((m) => (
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
                      {mode === "b" ? (
                        <td className="px-4 py-2.5 text-right">
                          {formatINR(m.allocated_downtime_cost)}
                        </td>
                      ) : null}
                      <td className="px-4 py-2.5 text-right font-semibold">
                        {formatINR(
                          mode === "a" ? m.direct_cost : m.total_cost,
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <Modal open={explainOpen} title="Explain This Number" onClose={() => setExplainOpen(false)}>
        {data ? (
          <div className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
            <p>
              <strong>Period:</strong> {data.date_from} to {data.date_to}
            </p>
            <p>
              <strong>Productive Machine Cost:</strong> {formatINR(data.kpis.productive_machine_cost)}
            </p>
            <p>
              <strong>Allocated Breakdown:</strong> {formatINR(data.kpis.allocated_breakdown_cost)}
            </p>
            <p>
              <strong>Allocated Blockage:</strong> {formatINR(data.kpis.allocated_blockage_cost)}
            </p>
            <p>
              <strong>Allocated Other:</strong> {formatINR(data.kpis.allocated_other_cost)}
            </p>
            <p>
              <strong>Unallocated Downtime Loss (separate):</strong>{" "}
              {formatINR(data.kpis.unallocated_downtime_cost)}
            </p>
            <p className="pt-2 text-xs text-slate-500">
              Revenue and profit/(loss) are aggregated strictly at part level using the final
              routing operation&apos;s accepted quantity. Machine-cost margin excludes unconfirmed
              non-machine overheads. All figures sum unrounded NUMERIC(18,6) intermediates and round
              once for display.
            </p>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
