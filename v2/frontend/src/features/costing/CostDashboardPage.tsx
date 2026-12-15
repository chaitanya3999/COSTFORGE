import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Download, Info } from "lucide-react";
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
import { apiRequest, getApiBaseUrl } from "../../services/apiClient";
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

export function CostDashboardPage({ mode }: { mode: "a" | "b" }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const dateFrom = searchParams.get("date_from") ?? "2026-12-01";
  const dateTo = searchParams.get("date_to") ?? "2026-12-31";
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [explainOpen, setExplainOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
      const res = await apiRequest<DashboardPayload>(`/dashboards/${mode}?${q.toString()}`);
      setData(res);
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

  const exportUrl = `${getApiBaseUrl()}/reports/export?view=${mode}&date_from=${encodeURIComponent(
    dateFrom,
  )}&date_to=${encodeURIComponent(dateTo)}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{title}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{question}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="df">
            Date from
          </label>
          <input
            id="df"
            type="date"
            value={dateFrom}
            onChange={(e) => updateDate("date_from", e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <label className="sr-only" htmlFor="dt">
            Date to
          </label>
          <input
            id="dt"
            type="date"
            value={dateTo}
            onChange={(e) => updateDate("date_to", e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
          />
          <button
            type="button"
            onClick={() => setExplainOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Info className="h-3.5 w-3.5" aria-hidden="true" /> Explain numbers
          </button>
          <a
            href={exportUrl}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
          </a>
        </div>
      </div>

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
              label="Accepted Quantity"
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

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-4 text-base font-semibold">Standard vs Actual Cycle Time (seconds)</h2>
            {chartData.length === 0 ? (
              <EmptyState
                title="No cycle-time bars yet"
                description="Commit shift production entries and run costing recalculation."
              />
            ) : (
              <div className="h-72 w-full">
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
