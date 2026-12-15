# 02 — Conflicts, Ambiguities & Gaps Analysis (Revised)

> **Phase 0 Deliverable — Mandatory Deep Study (Rev 2)**  
> Every contradiction between the Business Specification (PDF) and the Technical Baseline (DOCX), every illustrative mockup discrepancy observed visually on PDF page 8, and every "confirm before final design" open decision is documented below with a safe, **configurable** resolution.  
> **Convention:** Every default value not explicitly mandated by the PDF or DOCX is explicitly labelled **`(assumed)`** so Management/Finance can review and approve it before pilot go-live.

---

## 1. Document-to-Document Conflicts

### C-01: Machine Scope / Work Centres (`CNC + VMC` vs. `CNC, VMC, PDC, SPM`)
- **PDF (p. 1, p. 2, p. 7):** Scopes **41 machines** specifically as **9 CNC + 32 VMC**. Filters refer to `CNC/VMC type`.
- **DOCX (§6.4, §16):** Sample prototype work-centre list includes **CNC, VMC, PDC (Pressure Die Casting), and SPM (Special Purpose Machine)**.
- **Resolution:** Do **not** hard-code machine types as a fixed enum. Model `work_centres` as a **tenant-configurable master table**. Seed the Samarth Industries demo company with **9 CNC + 32 VMC = 41 machines**, while allowing any tenant admin to add `PDC`, `SPM`, or other work centres.

### C-02: Single Setup String vs. Multi-Setup Routing per Part (and Effective Dates)
- **PDF (p. 2, p. 3, p. 7):** Requires **multi-setup routings** per part, eligible machines, and versioned standard cycle times per setup/machine.
- **DOCX (§6.5, §10):** Prototype stores only one setup string and one cycle time per part row.
- **Resolution:** Normalize into `Part → RoutingOperation (versioned with effective_from / effective_to) → EligibleMachine & CycleTimeStandard (revision, effective_from, effective_to)`. Lookup precedence: **machine-specific override** > **operation default (`machine_id IS NULL`)** (see [04-costing-specification.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md)).

### C-03: PDF Page 8 Illustrative Dashboard Cost-Driver Bars vs. Headline Total (Visual Inspection)
- **Visual Inspection of PDF p. 8:**
  - **Dashboard A (Direct Cost — without downtime allocation):** KPIs show `12,000 pcs`, Revenue `₹30,00,000`, Manufacturing cost `₹31,20,000`, Profit/(loss) `(₹1,20,000)`. Bars ("Direct cost view, downtime excluded, ₹ lakh"): Productive machine cost `18.4` + Cycle-time variance `3.2` + Rejection impact `1.9` = **23.5 lakh** ≠ `₹31,20,000`. Legend slightly overlaps `VMC Setup 2`.
  - **Dashboard B (Cost Including Downtime Allocation):** Headline KPIs are **identical** to Dashboard A (`₹31,20,000` / `(₹1,20,000)`), despite adding breakdown `5.1` + blockage `2.6` + productive `18.4` + rejection `1.9` = **28.0 lakh** ≠ `₹31,20,000`. Bottom row (`Rejection impact`) is slightly clipped in the mockup.
- **Resolution:** Treat all PDF p. 8 figures strictly as **illustrative**. Do **NOT** reverse-engineer any formula to force bars to match `31.2`. In CostForge, Dashboard A and B totals strictly reconcile with unrounded `costing_results` components per [04-costing-specification.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md).

### C-04: Elapsed Start/End Time vs. Productive Machining Time
- **PDF (p. 2):** Warns that elapsed start-to-end time is **not** automatically productive machining time; unverified time must be labelled `estimated`.
- **DOCX (§10):** Suggested `ProductionEntry` schema lists `start/end` without separating `productive_seconds`.
- **Resolution:** Store both `run_start`/`run_end` (`elapsed_seconds`) and nullable `productive_seconds` + `productive_time_source`. Exact derivation formulas and labels are defined in [04-costing-specification.md §6](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md).

### C-05: Missing `/docs/` Files and `/docs/reference-frontend/` in Workspace
- **Observed:** Both documents were supplied inline; `/docs/reference-frontend/` does not exist in the workspace.
- **Resolution:** Build the modular React 19 + TS (strict) + Vite + Tailwind v4 frontend from scratch matching DOCX §9 architecture.

### C-06: Per-Entry vs. Part-Level Revenue & Profit (Double-Counting Risk)
- **Ambiguity:** DOCX §10 places `costing_results` per `production_entry_id`, while PDF p. 3 defines `revenue = accepted_saleable_qty × selling_price`. For a multi-setup part, storing revenue on every setup entry double-counts revenue.
- **Resolution:** `costing_results` rows per `production_entry_id` store **setup-level costs only**. Revenue, profit/(loss), and **machine-cost margin** (renamed from "gross margin" because non-machine overheads are excluded) are computed **strictly at part level** using the **final routing operation's `accepted_qty`** (see [04-costing-specification.md §2–4](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md)).

### C-07: Import File Scope & Void/Correct Lifecycle
- **DOCX (§6.6)** references shift production files; **PDF (p. 2)** requires **both** Production and Downtime reports (once per machine per shift).
- **Resolution:** Separate `production` and `downtime` templates, schemas, previews, and **void/correct-batch** workflows (never hard-delete committed batches). See [05-import-template-spec.md](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/05-import-template-spec.md).

### C-08: `rate_basis` Single Source of Truth
- **Conflict in Rev 1:** Rev 1 listed `rate_basis` in both `company_settings` and `machine_rates.includes_downtime_allowance`.
- **Resolution:** **`machine_rates.includes_downtime_allowance` is the single source of truth.** When `true` for the rate effective on `production_date`, downtime allocation is skipped for that machine/shift so `Dashboard B == Dashboard A`.

### C-09: Database Choice & Precision Fidelity
- **Conflict in Rev 1:** Rev 1 mentioned a SQLite option for tests and mixed `NUMERIC(18,4)` / `NUMERIC(18,6)`.
- **Resolution:** **PostgreSQL 16 only** for dev, tests, and production — required for exact `NUMERIC(18,6)` Decimal fidelity, `EXCLUDE USING gist` non-overlapping effective-date constraints, `UNIQUE ... NULLS NOT DISTINCT` on downtime keys, and Row-Level Security (RLS). Unrounded intermediates use `NUMERIC(18,6)`; batch totals sum unrounded values and round once to display precision (`2` decimals default, *assumed*).

---

## 2. "Confirm Before Final Design" Open Decisions (All Made Configurable)

Every default not specified in the PDF/DOCX is labelled **`(assumed)`** and surfaced in Company Settings as **Pending confirmation**:

| ID | Open Decision / Ambiguity | Source | Configurable Setting / Field | Default *(Assumed unless noted)* | Options Supported |
|---|---|---|---|---|---|
| G-01 | **Machine hourly-rate inclusions & downtime allowance** | PDF p.3, p.4, p.7; DOCX §11 | `machine_rates.includes_downtime_allowance`, `rate_inclusions_note` | `false` *(assumed)*, `pending_confirmation` | Per-rate boolean (`true` disables Dashboard B allocation to prevent double-counting) |
| G-02 | **Customer price unit & GST treatment** | PDF p.3, p.7; DOCX §11 | `price_tax_treatment`, `default_price_uom` | `exclusive_of_gst` *(assumed)*, `per_piece` *(assumed)* | `exclusive_of_gst`, `inclusive_of_gst` (normalized via `gst_rate_pct`) |
| G-03 | **Non-machine cost components** (freight, material, tooling) | PDF p.3 | `include_material_cost_in_mfg_cost`, `include_tooling_cost` | `false` *(assumed)* — machine-cost basis only | Boolean toggles when optional columns supplied |
| G-04 | **Definition of productive machining time** | PDF p.2, p.7; DOCX §11 | `productive_time_mode` | `require_verified_else_estimated` *(assumed)* | `require_verified_else_estimated`, `require_verified_else_incomplete`, `elapsed_minus_recorded_deductions` |
| G-05 | **Rejection & rework treatment** | PDF p.3, p.7; DOCX §11 | `quality_cost_treatment`, `rework_treatment` | `accepted_only_no_scrap_credit` *(assumed)*, `exclude_from_accepted` *(assumed)* | See [04-costing-specification.md §5](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md) |
| G-06 | **Downtime allocation method, `other` category & unallocated policy** | PDF p.4, p.7; DOCX §11 | `downtime_allocation_method`, `other_downtime_policy`, `unallocated_downtime_policy` | `proportional_productive_minutes` *(PDF initial option)*, `track_separately_exclude_from_allocation` *(assumed)*, `hold_as_unallocated_shift_loss` *(assumed)* | See [04-costing-specification.md §7](file:///Users/chaitanya/Codding/COSTFORGE/docs/analysis/04-costing-specification.md) |
| G-07 | **Rounding policy & precision** | DOCX §11 | `rounding_mode`, `currency_decimal_places`, `unit_cost_decimal_places` | `ROUND_HALF_UP` *(assumed)*, `2` *(assumed)*, `2` *(assumed)* | `ROUND_HALF_UP`, `ROUND_HALF_EVEN`; `2` or `4` dp |
| G-08 | **Alert thresholds & materiality delta** | PDF p.5, p.7 | `alert_thresholds_json` | Cycle `>+10%` (high `>=+20%`), rej `>3%`, dt `>30 min/shift` or `>=2` repeats/7d, worsening delta `>=5%` *(all assumed)* | Admin-editable per company |
| G-09 | **Pilot validator sign-off roster** | PDF p.7, p.8 | `pilot_validators_json` | Unassigned (`pending_confirmation`) | Production, Maintenance, Quality, Accounts/Finance contacts |
| G-10 | **Default shift definitions & overnight `production_date` rule** | DOCX §6.8 | `shifts` table | Shift A `06:00–14:00`, B `14:00–22:00`, C `22:00–06:00`, 30m break *(assumed)*; shift belongs to its **start date** *(assumed rule)* | Tenant-editable |
| G-11 | **Import commit policy & limits** | DOCX §13 | `import_commit_mode`, `MAX_IMPORT_BYTES`, `MAX_IMPORT_ROWS` | `all_or_nothing` *(assumed)*, `10 MB` *(assumed)*, `10,000 rows` *(assumed)* | `all_or_nothing`, `valid_rows_only` |
| G-12 | **Quantity reconciliation mode** | PDF p.2–3 | `qty_reconciliation_mode` | `strict_error` *(assumed)* | `strict_error`, `warning_allow_with_flag` |
| G-13 | **Back-dated master-data edit recalculation policy** | PDF p.3, DOCX §11 | `backdated_recalc_mode` | `mark_stale_and_prompt_recalc` *(assumed)* | `mark_stale_and_prompt_recalc`, `auto_recalculate_affected_dates` (both preserve old rows as `superseded_at`, logged in `audit_logs`) |
| G-14 | **External LLM Advisor opt-in** | PDF p.5 | `external_llm_enabled` | `false` *(assumed — safe default: deterministic mock/template explanations until tenant explicitly opts in)* | `false` (local template only), `true` (server-side Gemini provider with output number validator) |
