import { CheckCircle2, Lightbulb } from "lucide-react";

import { StatusBadge } from "../../components/common/Primitives";

const ANALYSIS_AREAS = [
  {
    area: "Cycle time",
    checks: "Actual vs standard by part, setup and machine; trend across shifts.",
    action: "Review program, tooling, offsets, fixture and machine condition where supported.",
  },
  {
    area: "Machine comparison",
    checks: "Same part/setup across machines eligible for that routing.",
    action: "Validate quality, capacity and process conditions before shifting work.",
  },
  {
    area: "Breakdown",
    checks: "Downtime minutes, frequency, reasons and repeated events by machine.",
    action: "Prioritise maintenance review for recurring breakdown patterns.",
  },
  {
    area: "Blockage",
    checks: "Blockage minutes and recorded reasons by machine/shift.",
    action: "Check material, operator handover, tool availability or waiting.",
  },
  {
    area: "Rejection",
    checks: "Rejected quantity and rejection rate by part, setup, machine and reason.",
    action: "Investigate recurring rejection reasons and compare process conditions.",
  },
  {
    area: "Price vs cost",
    checks: "Customer selling price compared with direct and downtime-adjusted cost.",
    action: "Flag parts where selling price is below calculated cost for pricing review.",
  },
];

const WORKFLOW_STEPS = [
  { num: "01", title: "Upload", desc: "Shift records" },
  { num: "02", title: "Validate", desc: "Check data quality" },
  { num: "03", title: "Detect", desc: "New / worsening issue" },
  { num: "04", title: "Assign", desc: "Owner and due date" },
  { num: "05", title: "Verify", desc: "Compare later shifts" },
];

export function AdvisorPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
            AI Improvement Advisor
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            The deterministic calculation engine detects verified issues; AI only explains findings,
            proposes hypotheses, and recommends next steps.
          </p>
        </div>
        <StatusBadge tone="warning">Backend alerts API: Vertical Slice 4</StatusBadge>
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

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <h2 className="text-base font-semibold">Rule Engine Analysis Coverage</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-3">Analysis Area</th>
                <th className="px-4 py-3">What the System Checks</th>
                <th className="px-4 py-3">Example Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {ANALYSIS_AREAS.map((a) => (
                <tr key={a.area}>
                  <td className="px-4 py-3 font-semibold">{a.area}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{a.checks}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{a.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-xl border border-sky-200 bg-sky-50 p-5 dark:border-sky-900 dark:bg-sky-950/40">
        <div className="flex items-start gap-3">
          <Lightbulb className="mt-0.5 h-5 w-5 shrink-0 text-sky-700 dark:text-sky-400" />
          <div className="space-y-1.5 text-sm text-sky-900 dark:text-sky-200">
            <p className="font-semibold">Governance Rules (Enforced Server-Side)</p>
            <ul className="space-y-1 text-xs">
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Confirmed findings are separated
                from hypotheses.
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Every alert links back to its
                source metrics and avoids unsupported blame.
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Financial opportunities are
                labelled as estimates, never guaranteed savings.
              </li>
              <li className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Alerts are deduplicated and fire
                only on new or materially worsening issues.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
