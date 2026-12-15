import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Plus, Search } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { Modal } from "../../components/common/Modal";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
} from "../../components/common/Primitives";
import { masterService } from "../../services/masterService";
import type { Machine, MachineRate, WorkCentre } from "../../types/domain";
import { formatINR } from "../../utils/format";

export function MachinesPage() {
  const { isAdmin } = useAuth();
  const [machines, setMachines] = useState<Machine[]>([]);
  const [workCentres, setWorkCentres] = useState<WorkCentre[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [wcId, setWcId] = useState("");
  const [selectedMachine, setSelectedMachine] = useState<Machine | null>(null);
  const [rates, setRates] = useState<MachineRate[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wcList, mPage] = await Promise.all([
        masterService.listWorkCentres(),
        masterService.listMachines(1, 50, search),
      ]);
      setWorkCentres(wcList);
      setMachines(mPage.items);
      if (!wcId && wcList[0]) setWcId(wcList[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load machines");
    } finally {
      setLoading(false);
    }
  }, [search, wcId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openRates = async (m: Machine) => {
    setSelectedMachine(m);
    try {
      const data = await masterService.listMachineRates(m.id);
      setRates(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load rate history");
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await masterService.createMachine({ work_centre_id: wcId, code, name, status: "active" });
      setAddOpen(false);
      setCode("");
      setName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create machine");
    }
  };

  const wcName = (id: string) => workCentres.find((w) => w.id === id)?.code ?? "—";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Machines & Rates</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Tenant-configurable work centres and effective-dated hourly rates.
          </p>
        </div>
        {isAdmin ? (
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700"
          >
            <Plus className="h-4 w-4" aria-hidden="true" /> Add Machine
          </button>
        ) : null}
      </div>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
        <input
          type="search"
          aria-label="Search machines"
          placeholder="Search machine code or name..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
        />
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      {loading ? (
        <LoadingState label="Loading machines..." />
      ) : machines.length === 0 ? (
        <EmptyState title="No machines found" description="Try adjusting your search or add a machine." />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-950/50">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Work Centre</th>
                <th className="px-4 py-3">Status</th>
                {isAdmin ? <th className="px-4 py-3 text-right">Rates</th> : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {machines.map((m) => (
                <tr key={m.id}>
                  <td className="px-4 py-3 font-medium">{m.code}</td>
                  <td className="px-4 py-3">{m.name}</td>
                  <td className="px-4 py-3">{wcName(m.work_centre_id)}</td>
                  <td className="px-4 py-3">
                    <StatusBadge tone={m.status === "active" ? "success" : "warning"}>
                      {m.status}
                    </StatusBadge>
                  </td>
                  {isAdmin ? (
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => void openRates(m)}
                        className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
                      >
                        Rate history
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={addOpen} title="Add Machine" onClose={() => setAddOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div>
            <label htmlFor="m-wc" className="block text-sm font-medium">
              Work Centre
            </label>
            <select
              id="m-wc"
              value={wcId}
              onChange={(e) => setWcId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            >
              {workCentres.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="m-code" className="block text-sm font-medium">
              Machine Code
            </label>
            <input
              id="m-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label htmlFor="m-name" className="block text-sm font-medium">
              Machine Name
            </label>
            <input
              id="m-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={selectedMachine !== null}
        title={`Rate History — ${selectedMachine?.code ?? ""}`}
        onClose={() => setSelectedMachine(null)}
      >
        {rates.length === 0 ? (
          <EmptyState title="No rates configured" description="Add an effective-dated hourly rate." />
        ) : (
          <div className="space-y-3">
            {rates.map((r) => (
              <div
                key={r.id}
                className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold tabular-nums">{formatINR(r.hourly_rate)}/hr</span>
                  <StatusBadge tone={r.includes_downtime_allowance ? "info" : "neutral"}>
                    {r.includes_downtime_allowance ? "Includes downtime" : "Excludes downtime"}
                  </StatusBadge>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  Effective {r.effective_from} → {r.effective_to ?? "Current"}
                </p>
                {r.rate_inclusions_note ? (
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {r.rate_inclusions_note}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
