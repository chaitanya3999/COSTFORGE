import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw, Trash2, Upload } from "lucide-react";

import { useAuth } from "../../app/providers/AuthProvider";
import { EmptyState, ErrorState, LoadingState, StatusBadge } from "../../components/common/Primitives";
import { apiRequest, getAccessToken, getApiBaseUrl } from "../../services/apiClient";

interface ImportRowError {
  row_number: number;
  column_name: string | null;
  severity: string;
  code: string;
  message: string;
}

interface ImportBatchSummary {
  id: string;
  import_type: string;
  file_name: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  duplicate_rows: number;
  created_at: string;
  committed_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  errors?: ImportRowError[];
}

interface HistoryResponse {
  items: ImportBatchSummary[];
  total: number;
  page: number;
  page_size: number;
}

export function ImportsPage() {
  const { isAdmin } = useAuth();
  const now = new Date();
  const defaultFrom = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
  const defaultTo = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
  const [recalcFrom, setRecalcFrom] = useState(defaultFrom);
  const [recalcTo, setRecalcTo] = useState(defaultTo);
  const [importType, setImportType] = useState<"production" | "downtime">("production");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportBatchSummary | null>(null);
  const [history, setHistory] = useState<ImportBatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<HistoryResponse>("/imports/history?page=1&page_size=25");
      setHistory(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load import history");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleDownloadTemplate = async () => {
    try {
      const token = getAccessToken();
      const res = await fetch(`${getApiBaseUrl()}/imports/templates/${importType}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `costforge_${importType}_template.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download template");
    }
  };

  const runUpload = async (mode: "preview" | "commit") => {
    if (!file) {
      setError("Please select a CSV file first.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await apiRequest<ImportBatchSummary>(`/imports/${importType}/${mode}`, {
        method: "POST",
        body: form,
      });
      setPreview(res);
      setNotice(
        mode === "preview"
          ? `Preview complete: ${res.valid_rows} valid, ${res.error_rows} error(s), ${res.duplicate_rows} duplicate(s).`
          : `Import ${res.status}: committed ${res.valid_rows} row(s), ${res.error_rows} error(s).`,
      );
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to ${mode} import`);
    } finally {
      setBusy(false);
    }
  };

  const handleVoid = async (batchId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest<ImportBatchSummary>(`/imports/${batchId}/void`, {
        method: "POST",
        body: { reason: "Voided via Shift Imports UI" },
      });
      setNotice("Import batch voided and linked entries soft-voided.");
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to void batch");
    }
  };

  const handleRecalculateRange = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ runs_processed: number; downtime_records_processed: number }>(
        "/costing/recalculate",
        { method: "POST", body: { date_from: recalcFrom, date_to: recalcTo } },
      );
      setNotice(
        `Costing recalculated (${recalcFrom} to ${recalcTo}): ${res.runs_processed} run(s) and ${res.downtime_records_processed} downtime record(s).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Recalculation failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            Shift Production &amp; Downtime Import
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Upload CSV shift records with server-side validation, duplicate detection, and row-level
            error reporting. Downtime is recorded once per machine per shift.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDownloadTemplate()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900"
          >
            <Download className="h-3.5 w-3.5" /> Download {importType} template
          </button>
          {isAdmin ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Recalculate from date"
                value={recalcFrom}
                onChange={(e) => setRecalcFrom(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <input
                type="date"
                aria-label="Recalculate to date"
                value={recalcTo}
                onChange={(e) => setRecalcTo(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRecalculateRange()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-600 px-3 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50 dark:text-sky-300"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Recalculate Period
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? <ErrorState message={error} onRetry={() => void loadHistory()} /> : null}

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <label className="mb-1 block text-xs font-medium" htmlFor="imp-type">
              Import Type
            </label>
            <select
              id="imp-type"
              value={importType}
              onChange={(e) => setImportType(e.target.value as "production" | "downtime")}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="production">Production Report (CSV)</option>
              <option value="downtime">Downtime Report (CSV)</option>
            </select>
          </div>
          <div className="flex-1 min-w-[220px]">
            <label className="mb-1 block text-xs font-medium" htmlFor="imp-file">
              CSV / XLSX File <span className="font-normal text-slate-500">(legacy .xls rejected)</span>
            </label>
            <input
              id="imp-file"
              type="file"
              accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
          </div>
          <div className="flex items-end gap-2 pt-5">
            <button
              type="button"
              disabled={busy || !file}
              onClick={() => void runUpload("preview")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
            >
              Validate &amp; Preview
            </button>
            <button
              type="button"
              disabled={busy || !file}
              onClick={() => void runUpload("commit")}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
            >
              <Upload className="h-4 w-4" /> Commit Import
            </button>
          </div>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Dates accepted: <code>YYYY-MM-DD</code>, <code>DD/MM/YYYY</code>, or{" "}
          <code>DD-MM-YYYY</code>. Elapsed start/end time is never treated as productive time unless{" "}
          <code>productive_minutes</code> is explicitly supplied.
        </p>
      </div>

      {preview && preview.errors && preview.errors.length > 0 ? (
        <div className="rounded-xl border border-amber-300 bg-white shadow-sm dark:border-amber-800 dark:bg-slate-900">
          <div className="border-b border-amber-200 px-5 py-3 dark:border-amber-900">
            <h2 className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              Row-Level Validation Issues ({preview.errors.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-amber-50/70 uppercase text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                <tr>
                  <th className="px-4 py-2">Row</th>
                  <th className="px-4 py-2">Code</th>
                  <th className="px-4 py-2">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {preview.errors.map((err, idx) => (
                  <tr key={`${err.row_number}-${idx}`}>
                    <td className="px-4 py-2 font-mono">{err.row_number}</td>
                    <td className="px-4 py-2 font-medium">{err.code}</td>
                    <td className="px-4 py-2">{err.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold">Import History</h2>
        </div>
        {loading ? (
          <div className="p-5">
            <LoadingState label="Loading import history..." />
          </div>
        ) : history.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No imports yet"
              description="Upload a shift production or downtime CSV file to get started."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
                <tr>
                  <th className="px-4 py-3">File</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Valid</th>
                  <th className="px-4 py-3 text-right">Errors</th>
                  <th className="px-4 py-3 text-right">Duplicates</th>
                  <th className="px-4 py-3">Uploaded</th>
                  {isAdmin ? <th className="px-4 py-3 text-right">Action</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {history.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-2.5 font-medium">{b.file_name}</td>
                    <td className="px-4 py-2.5 capitalize">{b.import_type}</td>
                    <td className="px-4 py-2.5">
                      <StatusBadge
                        tone={
                          b.status === "committed"
                            ? "success"
                            : b.status === "voided"
                              ? "danger"
                              : b.status === "failed"
                                ? "danger"
                                : "warning"
                        }
                      >
                        {b.status}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-2.5 text-right">{b.valid_rows}</td>
                    <td className="px-4 py-2.5 text-right">{b.error_rows}</td>
                    <td className="px-4 py-2.5 text-right">{b.duplicate_rows}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">
                      {new Date(b.created_at).toLocaleString("en-IN")}
                    </td>
                    {isAdmin ? (
                      <td className="px-4 py-2.5 text-right">
                        {b.status === "committed" ? (
                          <button
                            type="button"
                            onClick={() => void handleVoid(b.id)}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-300 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
                          >
                            <Trash2 className="h-3 w-3" /> Void
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
