import { useEffect, useState } from "react";

import {
  ErrorState,
  LoadingState,
  StatusBadge,
} from "../../components/common/Primitives";
import { masterService } from "../../services/masterService";
import type { CompanySettings } from "../../types/domain";

const SETTING_LABELS: Array<{ key: keyof CompanySettings; label: string; confirmKey?: string }> = [
  { key: "price_tax_treatment", label: "Customer Price Tax Treatment", confirmKey: "price_tax_treatment" },
  { key: "productive_time_mode", label: "Productive Time Definition", confirmKey: "productive_time_mode" },
  { key: "quality_cost_treatment", label: "Quality / Scrap Cost Treatment", confirmKey: "quality_rework_treatment" },
  { key: "rework_treatment", label: "Rework Treatment", confirmKey: "quality_rework_treatment" },
  { key: "downtime_allocation_method", label: "Downtime Allocation Method", confirmKey: "downtime_allocation_rules" },
  { key: "other_downtime_policy", label: "Other Downtime Category Policy", confirmKey: "downtime_allocation_rules" },
  { key: "rounding_mode", label: "Rounding Mode" },
  { key: "backdated_recalc_mode", label: "Back-dated Master Edit Recalculation" },
  { key: "import_commit_mode", label: "Import Commit Policy" },
  { key: "external_llm_enabled", label: "External LLM Advisor Opt-In" },
];

export function CompanySettingsPage() {
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    masterService
      .getCompanySettings()
      .then(setSettings)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load settings"))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <LoadingState label="Loading company settings..." />;
  if (error) return <ErrorState message={error} />;
  if (!settings) return null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Company Settings</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Configurable accounting & operational defaults. Items marked Pending confirmation should
          be signed off jointly by Production, Maintenance, Quality, and Accounts/Finance.
        </p>
      </div>

      <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
        {SETTING_LABELS.map((item) => {
          const confirmStatus = item.confirmKey
            ? settings.confirmation_status_json[item.confirmKey]
            : undefined;
          const isPending = confirmStatus === "pending_confirmation";
          const rawValue = settings[item.key];
          return (
            <div key={item.key} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">{item.label}</p>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Current value: <code className="font-mono">{String(rawValue)}</code>
                </p>
              </div>
              {isPending ? (
                <StatusBadge tone="warning">Pending confirmation</StatusBadge>
              ) : (
                <StatusBadge tone="success">Configured</StatusBadge>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
