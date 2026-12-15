import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Lightbulb, RefreshCw } from "lucide-react";

import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";

interface AlertRow {
  id: string;
  category: string;
  severity: "high" | "medium" | "low";
  title: string;
  confirmed_finding: string;
  hypotheses_json: string[];
  recommended_actions_json: string[];
  estimated_opportunity_note: string | null;
  status: string;
  occurrence_count: number;
  last_material_change_at: string;
}

interface ActionRow {
  id: string;
  alert_title: string;
  title: string;
  owner_name: string | null;
  due_date: string;
  status: string;
  verification_notes: string | null;
}

const WORKFLOW_STEPS = [
  { num: "01", title: "Upload", desc: "Shift records" },
  { num: "02", title: "Validate", desc: "Check data quality" },
  { num: "03", title: "Detect", desc: "New / worsening issue" },
  { num: "04", title: "Assign", desc: "Owner and due date" },
  { num: "05", title: "Verify", desc: "Compare later shifts" },
];

export function AdvisorPage() {
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [actions, setActions] = useState<ActionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [al, ac] = await Promise.all([
        apiRequest<AlertRow[]>("/alerts"),
        apiRequest<ActionRow[]>("/actions"),
      ]);
      setAlerts(al);
      setActions(ac);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load alerts");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleDetect = async () => {
    setDetecting(true);
    setNotice(null);
    setError(null);
    try {
      const now = new Date();
      const from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
      const to = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
      const res = await apiRequest<{ created: number; escalated: number; suppressed: number }>(
        "/alerts/detect",
        { method: "POST", body: { date_from: from, date_to: to } },
      );
      setNotice(
        `Rule scan complete: ${res.created} new, ${res.escalated} escalated, ${res.suppressed} deduplicated.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Alert detection failed");
    } finally {
      setDetecting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            AI Improvement Advisor
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Deterministic rule engine detects verified issues; AI only explains findings and
            recommends next steps.
          </p>
        </div>
        <button
          type="button"
          disabled={detecting}
          onClick={() => void handleDetect()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${detecting ? "animate-spin" : ""}`} />
          Run Rule Detection
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {WORKFLOW_STEPS.map((s) => (
          <div
            key={s.num}
            className="rounded-xl border border-slate-200 bg-white p-4 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs font-bold text-sky-600 dark:text-sky-400">{s.num}</p>
            <p className="mt-1 text-sm font-semibold">{s.title}</p>
            <p className="mt-0.5 text-xs text-slate-500">{s.desc}</p>
          </div>
        ))}
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold">Detected Alerts ({alerts.length})</h2>
        </div>
        {loading ? (
          <div className="p-5">
            <LoadingState label="Loading alerts..." />
          </div>
        ) : alerts.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No active alerts"
              description="Run Rule Detection after importing shift data and recalculating costing."
            />
          </div>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {alerts.map((al) => (
              <div key={al.id} className="space-y-2 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusBadge
                      tone={
                        al.severity === "high"
                          ? "danger"
                          : al.severity === "medium"
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {al.severity}
                    </StatusBadge>
                    <h3 className="font-semibold">{al.title}</h3>
                  </div>
                  <StatusBadge tone="neutral">
                    {al.status} · seen {al.occurrence_count}×
                  </StatusBadge>
                </div>
                <p className="text-sm text-slate-700 dark:text-slate-300">
                  <strong>Confirmed finding:</strong> {al.confirmed_finding}
                </p>
                {al.estimated_opportunity_note ? (
                  <p className="text-xs text-slate-500">
                    <strong>Estimated opportunity (not guaranteed):</strong>{" "}
                    {al.estimated_opportunity_note}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold">Assigned Actions ({actions.length})</h2>
        </div>
        {actions.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No action items assigned yet"
              description="Assign an owner and due date via POST /api/v1/alerts/:id/actions."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Due</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {actions.map((ac) => (
                  <tr key={ac.id}>
                    <td className="px-4 py-2.5 font-medium">{ac.title}</td>
                    <td className="px-4 py-2.5">{ac.owner_name ?? "—"}</td>
                    <td className="px-4 py-2.5 text-xs">{ac.due_date}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge tone={ac.status === "verified" ? "success" : "warning"}>
                        {ac.status}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
        <div className="flex items-start gap-2">
          <Lightbulb className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" /> Findings separated from hypotheses
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" /> Linked to source metrics
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" /> Estimates only, never guarantees
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
