# CostForge v1 — 04 Costing Engine & AI Advisor Logic

> Exact mathematical contracts are in [`../../docs/analysis/04-costing-specification.md`](../../docs/analysis/04-costing-specification.md).

---

## 1. Costing Engine Guarantees (`v1/backend/app/costing/`)

- **Zero floats (`INV-06`):** `require_decimal()` rejects `float` and `bool` with `TypeError`.
- **Single-round batch totals (`INV-07`):** Intermediates persist at `NUMERIC(18,6)`; displayed totals sum unrounded intermediates and round once (`ROUND_HALF_UP` default, configurable to `ROUND_HALF_EVEN`).
- **Overnight-shift rule:** A shift belongs to the calendar date on which it **starts** (`Shift C 22:00–06:00` → start date).
- **Cycle-time standard precedence:** Machine-specific override (`machine_id` set) > operation default (`machine_id IS NULL`).
- **Golden Test Vector (PDF p. 3):**
  - CNC `₹600/h`, std `60s` → `₹10.00`; actual `72s` → `₹12.00` (`+20.00%`)
  - VMC `₹480/h`, std `90s` → `₹12.00`; actual `100s` → `₹13.33`
  - Total std `₹22.00`, actual `₹25.33`; at price `₹24.00` → loss **`₹1.33/pc`**, machine-cost margin **`-5.56%`**
- **No double-counted revenue (`INV-05`):** Per-entry `costing_results` store setup-level costs only. Revenue, profit/(loss), and `machine-cost margin` are computed strictly at part level using the **final routing operation's `accepted_qty`**.
- **Downtime invariants:**
  - `INV-01`: `allocated + unallocated == total_machine_shift_allocatable_downtime_cost`
  - `INV-02`: `Dashboard B − Dashboard A == Σ allocated_downtime_total`
  - `INV-03`: When `machine_rates.includes_downtime_allowance = true`, allocation is `0` (`B == A`).
  - `INV-04`: Downtime never alters `standard_cycle_sec` or standard cost.
  - `INV-08`: Never dumps a shift's downtime onto another shift or last row.
- **Data-quality labels:** Every result carries `actual`, `estimated`, or `incomplete` with explicit reason codes (`MISSING_PRODUCTIVE_TIME`, `PRODUCTIVE_TIME_ESTIMATED_FROM_ELAPSED`, `ZERO_QUANTITY`, `ZERO_ACCEPTED_QTY`, `MISSING_MACHINE_RATE`, `MISSING_CYCLE_STANDARD`, `RATE_INCLUDES_DOWNTIME_ALLOWANCE`, `MISSING_ROUTING_OPERATION_RUNS`).

---

## 2. AI Improvement Advisor (`v1/backend/app/advisor/`)

1. **Deterministic detection (`rules.py`):** Covers `cycle_time`, `rejection`, `breakdown`, `blockage`, and `price_vs_cost` with configurable thresholds (`+10%` med / `+20%` high cycle variance, `3%` rejection, `30 min` downtime or `2` repeats/7d, `5%` worsening delta).
2. **Deduplication:** Stable SHA-256 fingerprint `(company_id | category | entity_key)`. `should_emit_or_escalate()` returns `new`, `worsening` (≥ delta %), or `suppress`.
3. **Structured honesty:** Separates **Confirmed finding** from **Possible causes / Hypotheses**, avoids blaming individuals, and labels financial notes as **Estimates only**.
4. **LLM hardening (`llm.py`):**
   - **Per-tenant opt-in:** `company_settings.external_llm_enabled` defaults to `false` (uses offline `TemplateMockProvider`).
   - **Prompt-injection defence:** Operator free-text notes are stripped of control chars, stripped of tag spoofing, truncated to 300 chars, and enclosed in `<UNTRUSTED_DATA>...</UNTRUSTED_DATA>`.
   - **Numeric output validator:** Every number in an LLM reply is checked against `source_metrics`. Any hallucinated number triggers automatic rejection and fallback to the deterministic template (`llm_validation_status = 'fallback_template'`).
