import { useCallback, useEffect, useState } from "react";
import { Plus } from "lucide-react";

import { Modal } from "../../components/common/Modal";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type { Customer, CustomerPrice, PaginatedResponse, Part } from "../../types/domain";
import { formatINR } from "../../utils/format";

export function CustomersPage() {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [prices, setPrices] = useState<CustomerPrice[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [custModalOpen, setCustModalOpen] = useState(false);
  const [cCode, setCCode] = useState("");
  const [cName, setCName] = useState("");
  const [cEmail, setCEmail] = useState("");

  const [priceModalOpen, setPriceModalOpen] = useState(false);
  const [pCustomerId, setPCustomerId] = useState("");
  const [pPartId, setPPartId] = useState("");
  const [pPrice, setPPrice] = useState("");
  const [pTax, setPTax] = useState<"exclusive_of_gst" | "inclusive_of_gst">("exclusive_of_gst");
  const [pGst, setPGst] = useState("18");
  const [pEffectiveFrom, setPEffectiveFrom] = useState("2026-01-01");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, prRes, ptRes] = await Promise.all([
        apiRequest<Customer[] | PaginatedResponse<Customer>>("/customers"),
        apiRequest<CustomerPrice[] | PaginatedResponse<CustomerPrice>>("/customer-prices"),
        apiRequest<Part[] | PaginatedResponse<Part>>("/parts"),
      ]);
      const cList = Array.isArray(cRes) ? cRes : cRes.items;
      const prList = Array.isArray(prRes) ? prRes : prRes.items;
      const ptList = Array.isArray(ptRes) ? ptRes : ptRes.items;
      setCustomers(cList);
      setPrices(prList);
      setParts(ptList);
      if (cList[0] && !pCustomerId) setPCustomerId(cList[0].id);
      if (ptList[0] && !pPartId) setPPartId(ptList[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load customers & prices");
    } finally {
      setLoading(false);
    }
  }, [pCustomerId, pPartId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAddCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest<Customer>("/customers", {
        method: "POST",
        body: { code: cCode, name: cName, contact_email: cEmail || null },
      });
      setCustModalOpen(false);
      setCCode("");
      setCName("");
      setCEmail("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create customer");
    }
  };

  const handleAddPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest<CustomerPrice>("/customer-prices", {
        method: "POST",
        body: {
          customer_id: pCustomerId,
          part_id: pPartId,
          selling_price: pPrice,
          tax_treatment: pTax,
          gst_rate_pct: pGst,
          effective_from: pEffectiveFrom,
        },
      });
      setPriceModalOpen(false);
      setPPrice("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add selling price");
    }
  };

  const custLabel = (id: string) => customers.find((c) => c.id === id)?.name ?? id.slice(0, 6);
  const partLabel = (id: string) => parts.find((p) => p.id === id)?.code ?? id.slice(0, 6);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Customers &amp; Effective-Dated Prices
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Admin-only commercial pricing with GST treatment and non-overlapping effective dates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCustModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
          >
            <Plus className="h-4 w-4" /> Add Customer
          </button>
          <button
            type="button"
            onClick={() => setPriceModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700"
          >
            <Plus className="h-4 w-4" /> Add Price
          </button>
        </div>
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      {loading ? (
        <LoadingState label="Loading customers & selling prices..." />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
            <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-base font-semibold">Customers ({customers.length})</h2>
            </div>
            {customers.length === 0 ? (
              <div className="p-5">
                <EmptyState title="No customers" description="Add your first customer account." />
              </div>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {customers.map((c) => (
                  <li key={c.id} className="flex items-center justify-between px-5 py-3 text-sm">
                    <div>
                      <p className="font-semibold">{c.name}</p>
                      <p className="text-xs text-slate-500">
                        {c.code}
                        {c.contact_email ? ` · ${c.contact_email}` : ""}
                      </p>
                    </div>
                    <StatusBadge tone={c.is_active ? "success" : "neutral"}>
                      {c.is_active ? "Active" : "Inactive"}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-3">
            <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
              <h2 className="text-base font-semibold">Effective-Dated Selling Prices</h2>
            </div>
            {prices.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  title="No prices configured"
                  description="Add selling prices so Dashboard A & B can calculate customer revenue."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
                    <tr>
                      <th className="px-4 py-3">Customer</th>
                      <th className="px-4 py-3">Part</th>
                      <th className="px-4 py-3 text-right">Price</th>
                      <th className="px-4 py-3">GST</th>
                      <th className="px-4 py-3">Effective</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {prices.map((pr) => (
                      <tr key={pr.id}>
                        <td className="px-4 py-2.5 font-medium">{custLabel(pr.customer_id)}</td>
                        <td className="px-4 py-2.5">{partLabel(pr.part_id)}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">
                          {formatINR(pr.selling_price)}
                        </td>
                        <td className="px-4 py-2.5 text-xs">
                          {pr.tax_treatment === "inclusive_of_gst" ? "Incl." : "Excl."}{" "}
                          {pr.gst_rate_pct}%
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-500">
                          {pr.effective_from}
                          {pr.effective_to ? ` → ${pr.effective_to}` : " → current"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      <Modal open={custModalOpen} title="Add Customer" onClose={() => setCustModalOpen(false)}>
        <form onSubmit={(e) => void handleAddCustomer(e)} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="c-code">
              Customer Code
            </label>
            <input
              id="c-code"
              required
              value={cCode}
              onChange={(e) => setCCode(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="c-name">
              Customer Name
            </label>
            <input
              id="c-name"
              required
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="c-email">
              Contact Email (optional)
            </label>
            <input
              id="c-email"
              type="email"
              value={cEmail}
              onChange={(e) => setCEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCustModalOpen(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save Customer
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={priceModalOpen} title="Add Selling Price" onClose={() => setPriceModalOpen(false)}>
        <form onSubmit={(e) => void handleAddPrice(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="pr-c">
                Customer
              </label>
              <select
                id="pr-c"
                required
                value={pCustomerId}
                onChange={(e) => setPCustomerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="pr-p">
                Part
              </label>
              <select
                id="pr-p"
                required
                value={pPartId}
                onChange={(e) => setPPartId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                {parts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="pr-val">
                Price (₹)
              </label>
              <input
                id="pr-val"
                required
                value={pPrice}
                onChange={(e) => setPPrice(e.target.value)}
                placeholder="24.00"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="pr-tax">
                Tax Treatment
              </label>
              <select
                id="pr-tax"
                value={pTax}
                onChange={(e) =>
                  setPTax(e.target.value as "exclusive_of_gst" | "inclusive_of_gst")
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="exclusive_of_gst">Excl. GST</option>
                <option value="inclusive_of_gst">Incl. GST</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium" htmlFor="pr-gst">
                GST %
              </label>
              <input
                id="pr-gst"
                value={pGst}
                onChange={(e) => setPGst(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="pr-eff">
              Effective From
            </label>
            <input
              id="pr-eff"
              type="date"
              required
              value={pEffectiveFrom}
              onChange={(e) => setPEffectiveFrom(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPriceModalOpen(false)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-700"
            >
              Save Price
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
