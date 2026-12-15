import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type {
  Customer,
  CycleTimeStandard,
  Machine,
  PaginatedResponse,
  Part,
  RoutingOperation,
  WorkCentre,
} from "../../types/domain";

export function PartsPage() {
  const { isAdmin } = useAuth();
  const [parts, setParts] = useState<Part[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [workCentres, setWorkCentres] = useState<WorkCentre[]>([]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [expandedPartId, setExpandedPartId] = useState<string | null>(null);
  const [routings, setRoutings] = useState<RoutingOperation[]>([]);
  const [selectedRoutingId, setSelectedRoutingId] = useState<string | null>(null);
  const [standards, setStandards] = useState<CycleTimeStandard[]>([]);

  // Modals
  const [partModalOpen, setPartModalOpen] = useState(false);
  const [partCode, setPartCode] = useState("");
  const [partName, setPartName] = useState("");
  const [partCustomerId, setPartCustomerId] = useState("");
  const [partUom, setPartUom] = useState("pcs");

  const [routingModalOpen, setRoutingModalOpen] = useState(false);
  const [rWorkCentreId, setRWorkCentreId] = useState("");
  const [rSequence, setRSequence] = useState("1");
  const [rSetupCode, setRSetupCode] = useState("");
  const [rSetupName, setRSetupName] = useState("");
  const [rEffectiveFrom, setREffectiveFrom] = useState("2026-01-01");

  const [stdModalOpen, setStdModalOpen] = useState(false);
  const [sMachineId, setSMachineId] = useState("");
  const [sSeconds, setSSeconds] = useState("60");
  const [sEffectiveFrom, setSEffectiveFrom] = useState("2026-01-01");
  const [sReason, setSReason] = useState("");

  const loadBase = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pRes, wcRes, mRes] = await Promise.all([
        apiRequest<Part[] | PaginatedResponse<Part>>("/parts"),
        apiRequest<WorkCentre[]>("/work-centres"),
        apiRequest<PaginatedResponse<Machine>>("/machines?page=1&page_size=200"),
      ]);
      const pList = Array.isArray(pRes) ? pRes : pRes.items;
      setParts(pList);
      setWorkCentres(wcRes);
      setMachines(mRes.items);
      if (wcRes[0] && !rWorkCentreId) setRWorkCentreId(wcRes[0].id);
      if (isAdmin) {
        const cRes = await apiRequest<Customer[] | PaginatedResponse<Customer>>("/customers");
        const cList = Array.isArray(cRes) ? cRes : cRes.items;
        setCustomers(cList);
        if (cList[0] && !partCustomerId) setPartCustomerId(cList[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load parts");
    } finally {
      setLoading(false);
    }
  }, [isAdmin, partCustomerId, rWorkCentreId]);

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  const loadRoutings = useCallback(async (partId: string) => {
    try {
      const list = await apiRequest<RoutingOperation[]>(`/parts/${partId}/routings`);
      setRoutings(list);
      setSelectedRoutingId(list[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load routings");
    }
  }, []);

  const loadStandards = useCallback(async (routingId: string) => {
    try {
      const list = await apiRequest<CycleTimeStandard[]>(`/routings/${routingId}/cycle-standards`);
      setStandards(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load cycle standards");
    }
  }, []);

  useEffect(() => {
    if (selectedRoutingId) void loadStandards(selectedRoutingId);
    else setStandards([]);
  }, [selectedRoutingId, loadStandards]);

  const togglePart = (partId: string) => {
    if (expandedPartId === partId) {
      setExpandedPartId(null);
      setRoutings([]);
      setSelectedRoutingId(null);
    } else {
      setExpandedPartId(partId);
      void loadRoutings(partId);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return parts;
    return parts.filter(
      (p) => p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q),
    );
  }, [parts, search]);

  const wcName = (id: string) => workCentres.find((w) => w.id === id)?.code ?? id.slice(0, 6);
  const custName = (id: string) => customers.find((c) => c.id === id)?.name ?? "—";
  const machineLabel = (id: string | null) =>
    id ? (machines.find((m) => m.id === id)?.code ?? id.slice(0, 6)) : "Default (all eligible)";

  const handleCreatePart = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest<Part>("/parts", {
        method: "POST",
        body: {
          customer_id: partCustomerId,
          code: partCode,
          name: partName,
          unit_of_measure: partUom,
        },
      });
      setPartModalOpen(false);
      setPartCode("");
      setPartName("");
      await loadBase();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create part");
    }
  };

  const handleCreateRouting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expandedPartId) return;
    setError(null);
    try {
      await apiRequest<RoutingOperation>(`/parts/${expandedPartId}/routings`, {
        method: "POST",
        body: {
          work_centre_id: rWorkCentreId,
          sequence: Number(rSequence),
          setup_code: rSetupCode,
          setup_name: rSetupName,
          effective_from: rEffectiveFrom,
        },
      });
      setRoutingModalOpen(false);
      setRSetupCode("");
      setRSetupName("");
      await loadRoutings(expandedPartId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add routing setup");
    }
  };

  const handleCreateStandard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRoutingId) return;
    setError(null);
    try {
      await apiRequest<CycleTimeStandard>(`/routings/${selectedRoutingId}/cycle-standards`, {
        method: "POST",
        body: {
          machine_id: sMachineId || null,
          standard_cycle_seconds: Number(sSeconds),
          effective_from: sEffectiveFrom,
          reason: sReason,
        },
      });
      setStdModalOpen(false);
      setSReason("");
      await loadStandards(selectedRoutingId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add cycle standard");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Parts &amp; Multi-Setup Routings
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Configure part definitions, ordered routing setups (CNC → VMC), and versioned cycle
            standards.
          </p>
        </div>
        {isAdmin ? (
          <button
            type="button"
            onClick={() => setPartModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700"
          >
            <Plus className="h-4 w-4" /> Add Part
          </button>
        ) : null}
      </div>

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
        <input
          type="search"
          aria-label="Search parts"
          placeholder="Search by part code or name..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-900"
        />
      </div>

      {error ? <ErrorState message={error} onRetry={() => void loadBase()} /> : null}

      {loading ? (
        <LoadingState label="Loading parts & routings..." />
      ) : filtered.length === 0 ? (
        <EmptyState
          title="No parts found"
          description="Add a part and configure its multi-setup routing operations."
        />
      ) : (
        <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-sm dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
          {filtered.map((part) => {
            const expanded = expandedPartId === part.id;
            return (
              <div key={part.id}>
                <button
                  type="button"
                  onClick={() => togglePart(part.id)}
                  className="flex w-full items-center justify-between px-5 py-3.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <div className="flex items-center gap-3">
                    {expanded ? (
                      <ChevronDown className="h-4 w-4 text-slate-500" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-slate-500" />
                    )}
                    <div>
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {part.code}{" "}
                        <span className="font-normal text-slate-500">· {part.name}</span>
                      </p>
                      <p className="text-xs text-slate-500">
                        {isAdmin ? `Customer: ${custName(part.customer_id)} · ` : ""}UOM:{" "}
                        {part.unit_of_measure}
                      </p>
                    </div>
                  </div>
                  <StatusBadge tone={part.is_active ? "success" : "neutral"}>
                    {part.is_active ? "Active" : "Inactive"}
                  </StatusBadge>
                </button>

                {expanded ? (
                  <div className="border-t border-slate-200 bg-slate-50/60 p-5 dark:border-slate-800 dark:bg-slate-950/40">
                    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                      <div>
                        <div className="mb-2 flex items-center justify-between">
                          <h3 className="text-sm font-semibold">Routing Setups</h3>
                          {isAdmin ? (
                            <button
                              type="button"
                              onClick={() => setRoutingModalOpen(true)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
                            >
                              <Plus className="h-3 w-3" /> Add Setup
                            </button>
                          ) : null}
                        </div>
                        {routings.length === 0 ? (
                          <p className="text-xs text-slate-500">No routing setups configured yet.</p>
                        ) : (
                          <div className="space-y-2">
                            {routings.map((r) => (
                              <button
                                key={r.id}
                                type="button"
                                onClick={() => setSelectedRoutingId(r.id)}
                                className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs ${
                                  selectedRoutingId === r.id
                                    ? "border-sky-500 bg-sky-50 dark:bg-sky-950/40"
                                    : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
                                }`}
                              >
                                <span>
                                  <strong>#{r.sequence}</strong> {r.setup_code} — {r.setup_name} (
                                  {wcName(r.work_centre_id)})
                                </span>
                                <span className="text-slate-500">rev {r.revision}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="mb-2 flex items-center justify-between">
                          <h3 className="text-sm font-semibold">Cycle-Time Standards</h3>
                          {isAdmin && selectedRoutingId ? (
                            <button
                              type="button"
                              onClick={() => setStdModalOpen(true)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
                            >
                              <Plus className="h-3 w-3" /> Add Standard
                            </button>
                          ) : null}
                        </div>
                        {!selectedRoutingId ? (
                          <p className="text-xs text-slate-500">Select a routing setup.</p>
                        ) : standards.length === 0 ? (
                          <p className="text-xs text-slate-500">
                            No cycle-time standards recorded yet.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {standards.map((s) => (
                              <div
                                key={s.id}
                                className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900"
                              >
                                <div>
                                  <p className="font-semibold">
                                    {s.standard_cycle_seconds}s · {machineLabel(s.machine_id)}
                                  </p>
                                  <p className="text-slate-500">
                                    From {s.effective_from}
                                    {s.effective_to ? ` to ${s.effective_to}` : " (current)"}
                                    {s.reason ? ` · ${s.reason}` : ""}
                                  </p>
                                </div>
                                <StatusBadge tone="neutral">rev {s.revision}</StatusBadge>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <Modal open={partModalOpen} title="Add Part" onClose={() => setPartModalOpen(false)}>
        <form onSubmit={(e) => void handleCreatePart(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="p-cust">
              Customer
            </label>
            <select
              id="p-cust"
              required
              value={partCustomerId}
              onChange={(e) => setPartCustomerId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="p-code">
              Part Code
            </label>
            <input
              id="p-code"
              required
              value={partCode}
              onChange={(e) => setPartCode(e.target.value)}
              placeholder="e.g. P-100"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="p-name">
              Part Name
            </label>
            <input
              id="p-name"
              required
              value={partName}
              onChange={(e) => setPartName(e.target.value)}
              placeholder="e.g. Bearing Housing"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="p-uom">
              Unit of Measure
            </label>
            <input
              id="p-uom"
              required
              value={partUom}
              onChange={(e) => setPartUom(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPartModalOpen(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save Part
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={routingModalOpen}
        title="Add Routing Setup"
        onClose={() => setRoutingModalOpen(false)}
      >
        <form onSubmit={(e) => void handleCreateRouting(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="r-seq">
                Sequence
              </label>
              <input
                id="r-seq"
                type="number"
                min={1}
                required
                value={rSequence}
                onChange={(e) => setRSequence(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="r-wc">
                Work Centre
              </label>
              <select
                id="r-wc"
                required
                value={rWorkCentreId}
                onChange={(e) => setRWorkCentreId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                {workCentres.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="r-code">
              Setup Code
            </label>
            <input
              id="r-code"
              required
              value={rSetupCode}
              onChange={(e) => setRSetupCode(e.target.value)}
              placeholder="e.g. OP10-CNC"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="r-name">
              Setup Name
            </label>
            <input
              id="r-name"
              required
              value={rSetupName}
              onChange={(e) => setRSetupName(e.target.value)}
              placeholder="e.g. CNC Turning Setup 1"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="r-eff">
              Effective From
            </label>
            <input
              id="r-eff"
              type="date"
              required
              value={rEffectiveFrom}
              onChange={(e) => setREffectiveFrom(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setRoutingModalOpen(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save Setup
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={stdModalOpen}
        title="Add Cycle-Time Standard"
        onClose={() => setStdModalOpen(false)}
      >
        <form onSubmit={(e) => void handleCreateStandard(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="s-mach">
              Machine (leave blank for routing default)
            </label>
            <select
              id="s-mach"
              value={sMachineId}
              onChange={(e) => setSMachineId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="">Default (all eligible machines)</option>
              {machines.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} — {m.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="s-sec">
                Standard Cycle (sec)
              </label>
              <input
                id="s-sec"
                type="number"
                min={1}
                required
                value={sSeconds}
                onChange={(e) => setSSeconds(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="s-eff">
                Effective From
              </label>
              <input
                id="s-eff"
                type="date"
                required
                value={sEffectiveFrom}
                onChange={(e) => setSEffectiveFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="s-reason">
              Reason / Revision Note
            </label>
            <input
              id="s-reason"
              value={sReason}
              onChange={(e) => setSReason(e.target.value)}
              placeholder="e.g. Initial time study"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setStdModalOpen(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save Standard
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
