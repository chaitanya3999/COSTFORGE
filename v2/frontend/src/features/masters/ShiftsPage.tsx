import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type { ShiftDefinition } from "../../types/domain";

export function ShiftsPage() {
  const { isAdmin } = useAuth();
  const [shifts, setShifts] = useState<ShiftDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [start, setStart] = useState("06:00");
  const [end, setEnd] = useState("14:00");
  const [breakMin, setBreakMin] = useState("30");
  const [nominalMin, setNominalMin] = useState("480");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setShifts(await apiRequest<ShiftDefinition[]>("/shifts"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load shifts");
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
      await apiRequest("/shifts", {
        method: "POST",
        body: {
          code, name, start_time: start, end_time: end,
          break_minutes: Number(breakMin), nominal_minutes: Number(nominalMin),
        },
      });
      setOpen(false);
      setCode("");
      setName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create shift");
    }
  };

  const toggleActive = async (s: ShiftDefinition) => {
    setError(null);
    try {
      await apiRequest(`/shifts/${s.id}`, { method: "PATCH", body: { is_active: !s.is_active } });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update shift");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Shift Definitions</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Configure shift timings, break deductions, and nominal capacity minutes (supports overnight shifts).
          </p>
        </div>
        {isAdmin ? (
          <button type="button" onClick={() => setOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700">
            <Plus className="h-4 w-4" /> Add Shift
          </button>
        ) : null}
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="p-5"><LoadingState label="Loading shifts..." /></div>
        ) : shifts.length === 0 ? (
          <div className="p-5"><EmptyState title="No shifts configured" description="Add Shift A, B, and C." /></div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Window</th>
                <th className="px-4 py-3 text-right">Break (min)</th>
                <th className="px-4 py-3 text-right">Nominal (min)</th>
                <th className="px-4 py-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {shifts.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{s.code}</td>
                  <td className="px-4 py-3 font-medium">{s.name}</td>
                  <td className="px-4 py-3">{s.start_time.slice(0, 5)} – {s.end_time.slice(0, 5)}</td>
                  <td className="px-4 py-3 text-right">{s.break_minutes}</td>
                  <td className="px-4 py-3 text-right">{s.nominal_minutes}</td>
                  <td className="px-4 py-3">
                    {isAdmin ? (
                      <button type="button" onClick={() => void toggleActive(s)}>
                        <StatusBadge tone={s.is_active ? "success" : "danger"}>{s.is_active ? "Active" : "Inactive"}</StatusBadge>
                      </button>
                    ) : (
                      <StatusBadge tone={s.is_active ? "success" : "danger"}>{s.is_active ? "Active" : "Inactive"}</StatusBadge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={open} title="Add Shift" onClose={() => setOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-code">Code</label>
              <input id="sh-code" required value={code} onChange={(e) => setCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-name">Name</label>
              <input id="sh-name" required value={name} onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-start">Start</label>
              <input id="sh-start" type="time" required value={start} onChange={(e) => setStart(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-end">End</label>
              <input id="sh-end" type="time" required value={end} onChange={(e) => setEnd(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-brk">Break (min)</label>
              <input id="sh-brk" type="number" min={0} required value={breakMin} onChange={(e) => setBreakMin(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="sh-nom">Nominal (min)</label>
              <input id="sh-nom" type="number" min={1} required value={nominalMin} onChange={(e) => setNominalMin(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Save Shift</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
