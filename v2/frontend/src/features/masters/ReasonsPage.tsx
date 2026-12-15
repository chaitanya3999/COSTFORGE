import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";

interface ReasonRow {
  id: string;
  category: string;
  code: string;
  label: string;
  is_active: boolean;
}

export function ReasonsPage() {
  const { isAdmin } = useAuth();
  const [items, setItems] = useState<ReasonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const [category, setCategory] = useState("downtime_breakdown");
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await apiRequest<ReasonRow[]>("/reasons"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load reason codes");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest("/reasons", { method: "POST", body: { category, code, label } });
      setOpen(false);
      setCode("");
      setLabel("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add reason code");
    }
  };

  const handleDelete = async (r: ReasonRow) => {
    if (!window.confirm(`Delete reason code ${r.code}?`)) return;
    setError(null);
    try {
      await apiRequest(`/reasons/${r.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete reason code");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Reason Codes</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Coded downtime and rejection reasons for Pareto analysis and consistent shift reporting.
          </p>
        </div>
        {isAdmin ? (
          <button type="button" onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700">
            <Plus className="h-4 w-4" /> Add Reason
          </button>
        ) : null}
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="p-5"><LoadingState label="Loading reason codes..." /></div>
        ) : items.length === 0 ? (
          <div className="p-5"><EmptyState title="No reason codes yet" description="Add coded downtime and rejection reasons." /></div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Label</th>
                {isAdmin ? <th className="px-4 py-3 text-right">Action</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3"><StatusBadge tone="neutral">{r.category}</StatusBadge></td>
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{r.code}</td>
                  <td className="px-4 py-3">{r.label}</td>
                  {isAdmin ? (
                    <td className="px-4 py-3 text-right">
                      <button type="button" onClick={() => void handleDelete(r)}
                        className="rounded-md border border-rose-300 p-1.5 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={open} title="Add Reason Code" onClose={() => setOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="rc-cat">Category</label>
            <select id="rc-cat" value={category} onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900">
              <option value="downtime_breakdown">Downtime — Breakdown</option>
              <option value="downtime_blockage">Downtime — Blockage</option>
              <option value="downtime_other">Downtime — Other</option>
              <option value="rejection">Rejection</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="rc-code">Code</label>
            <input id="rc-code" required value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. BRK-SPINDLE"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="rc-label">Label</label>
            <input id="rc-label" required value={label} onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Spindle bearing fault"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Save</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
