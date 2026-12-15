import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";

interface CompanyRow {
  id: string;
  code: string;
  legal_name: string;
  currency: string;
  is_active: boolean;
}

export function CompaniesPage() {
  const [items, setItems] = useState<CompanyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [code, setCode] = useState("");
  const [legalName, setLegalName] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setItems(await apiRequest<CompanyRow[]>("/platform/companies"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load companies");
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
      await apiRequest("/platform/companies", {
        method: "POST",
        body: { code, legal_name: legalName, currency: "INR", timezone: "Asia/Kolkata" },
      });
      setModalOpen(false);
      setCode("");
      setLegalName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create company");
    }
  };

  const toggleActive = async (c: CompanyRow) => {
    setError(null);
    try {
      await apiRequest(`/platform/companies/${c.id}`, {
        method: "PATCH",
        body: { is_active: !c.is_active },
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update company");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Companies (Super Admin)</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Provision and manage active tenant companies.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700"
        >
          <Plus className="h-4 w-4" /> Add Company
        </button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}
      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="p-5"><LoadingState label="Loading companies..." /></div>
        ) : items.length === 0 ? (
          <div className="p-5"><EmptyState title="No active companies" description="Create your first company." /></div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Legal Name</th>
                <th className="px-4 py-3">Currency</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {items.map((c) => (
                <tr key={c.id}>
                  <td className="px-4 py-3 font-mono text-xs font-semibold">{c.code}</td>
                  <td className="px-4 py-3 font-medium">{c.legal_name}</td>
                  <td className="px-4 py-3">{c.currency}</td>
                  <td className="px-4 py-3">
                    <StatusBadge tone={c.is_active ? "success" : "danger"}>{c.is_active ? "Active" : "Inactive"}</StatusBadge>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => void toggleActive(c)}
                      className="rounded-md border border-slate-300 px-2.5 py-1 text-xs hover:bg-slate-100 dark:border-slate-700"
                    >
                      {c.is_active ? "Deactivate" : "Activate"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <Modal open={modalOpen} title="Add Company" onClose={() => setModalOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="co-code">Code</label>
            <input id="co-code" required value={code} onChange={(e) => setCode(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="co-name">Legal Name</label>
            <input id="co-name" required value={legalName} onChange={(e) => setLegalName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700">Cancel</button>
            <button type="submit" className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700">Create</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
