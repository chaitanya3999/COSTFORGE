import { useCallback, useEffect, useState } from "react";

import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest } from "../../services/apiClient";
import type { AuditLogEntry, PaginatedResponse } from "../../types/domain";

export function AuditLogPage() {
  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<PaginatedResponse<AuditLogEntry>>(
        `/audit-logs?page=${page}&page_size=25`,
      );
      setItems(res.items);
      setTotalPages(res.total_pages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load audit trail");
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Immutable Audit Trail</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Append-only record of master-data changes, imports, recalculations, and authentication
          events (enforced at the database level).
        </p>
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} /> : null}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="p-5">
            <LoadingState label="Loading audit logs..." />
          </div>
        ) : items.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No audit events yet"
              description="Actions such as logins, master edits, imports, and recalculations appear here."
            />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 uppercase text-slate-500 dark:bg-slate-800/50">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Entity</th>
                    <th className="px-4 py-3">Request ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {items.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2.5 whitespace-nowrap text-slate-500">
                        {new Date(a.created_at).toLocaleString("en-IN")}
                      </td>
                      <td className="px-4 py-2.5">
                        <p className="font-medium">{a.actor_email}</p>
                        <p className="text-[11px] text-slate-500">{a.actor_role}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusBadge tone="neutral">{a.action}</StatusBadge>
                      </td>
                      <td className="px-4 py-2.5">
                        {a.entity_type}
                        {a.entity_id ? (
                          <span className="ml-1 font-mono text-[11px] text-slate-400">
                            {a.entity_id.slice(0, 8)}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400">
                        {a.request_id ? a.request_id.slice(0, 8) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-slate-200 px-4 py-3 text-xs dark:border-slate-800">
              <span>
                Page {page} of {totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-50 dark:border-slate-700"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-50 dark:border-slate-700"
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
