# 04 — Authoritative Costing Specification

> **Phase 0 Deliverable — Mathematical Contract & Test Specification**  
> This document defines the exact, server-side, `Decimal`-only costing formulas, worked numeric examples for every configurable option, multi-setup aggregation rules, data-quality labelling, and mandatory test invariants.  
> **Rule:** Never use floating-point arithmetic (`float`). All durations are stored and computed in integer `seconds` (downtime inputs in integer `minutes`, multiplied by `60` internally). Intermediate calculations run at full `Decimal` precision (`NUMERIC(18,6)` when persisted); batch totals sum **unrounded** values and round once for display/output (`NUMERIC(18,2)` default, configurable).

---

## 1. Precision, Rounding & Rate-Basis Rules

| Rule | Specification |
|---|---|
| **Intermediate precision** | Python `decimal.Decimal` (context prec = 28); persisted unrounded/high-precision values in PostgreSQL `NUMERIC(18,6)`. |
| **Rounding policy** | Centralised in `backend/app/costing/rounding.py`. Configurable per tenant: `ROUND_HALF_UP` (*assumed default*) or `ROUND_HALF_EVEN`. Decimal places: `currency_decimal_places` = `2` (*assumed*), `unit_cost_decimal_places` = `2` (*assumed*, configurable to `4`). |
| **Batch totals rule** | Always sum **unrounded** `NUMERIC(18,6)` line values, then round the final displayed total once. Never sum pre-rounded per-piece display figures. |
| **Single source of truth for `rate_basis`** | Stored **per `machine_rates` row** (`includes_downtime_allowance: bool`). There is **no** conflicting company-wide override flag; when a new rate is created, its `includes_downtime_allowance` defaults to the tenant's onboarding confirmation note (*assumed default: `false`*). |
| **Overnight-shift `production_date` rule** | A shift belongs to the calendar date on which the shift **starts**. Example: Shift C (`22:00–06:00`) starting `2026-12-14 22:00` and ending `2026-12-15 06:00` has `production_date = 2026-12-14` for both `production_entries` and `downtime_entries`. Run times crossing midnight compute `elapsed_seconds` across the date boundary (never negative). |
| **Effective-date lookup** | Always resolved using `production_date`: `effective_from <= production_date AND (effective_to IS NULL OR production_date <= effective_to)`. |
| **Cycle-time standard lookup precedence** | (1) Active **machine-specific** override (`routing_operation_id`, `machine_id`, effective on `production_date`); (2) Active **operation default** (`routing_operation_id`, `machine_id IS NULL`, effective on `production_date`); (3) None found → `data_quality = incomplete`, reason `MISSING_CYCLE_STANDARD`. |

---

## 2. Per-Entry (`production_entries`) vs. Part-Level Aggregation

> **CRITICAL RULE (Double-Counting Prevention):**  
> `production_entries` represent a single **setup / routing operation** run. Therefore, **`costing_results` rows keyed by `production_entry_id` MUST NOT store `revenue`, `profit_loss`, or `machine_cost_margin_pct`.**  
> Storing revenue on every setup row of a 2-setup part would double-count revenue. Revenue, profit/(loss), and machine-cost margin are **computed strictly at the part-and-customer aggregation level** using the **final routing operation's `accepted_qty`** (for the selected period/filter).

- **Per-entry (`costing_results`) holds:** `machine_rate_id`, `cycle_standard_id`, `hourly_rate_used`, `standard_cycle_sec`, `actual_cycle_sec`, `cycle_variance_sec`, `cycle_variance_pct`, `standard_cost_per_piece`, `actual_direct_cost_per_piece` (physical processing cost at this setup), `batch_direct_cost`, `allocated_breakdown_cost`, `allocated_blockage_cost`, `allocated_other_cost`, `allocated_downtime_total`, `batch_total_cost`, `data_quality`, `quality_notes_json`, **`settings_snapshot_json`** (exact tenant settings & `engine_version` active at calculation time).
- **Part-level aggregation holds:** `final_accepted_qty`, `total_batch_direct_cost` (sum across all routing operations), `total_batch_downtime_alloc`, `total_batch_cost`, `saleable_cost_per_piece`, `customer_price_id`, `selling_price_excl_gst`, `revenue`, `profit_loss`, `machine_cost_margin_pct` (**renamed from "gross margin"** because it reflects machine-cost-based margin before non-machine overheads).

---

## 3. Core Formulas & Golden Test Vector (PDF p. 3)

### Formulas
- **Standard machine cost / piece (setup):**  
  `hourly_rate × standard_cycle_seconds ÷ 3600`  
  Multi-setup part standard cost = `Σ (setup standard machine cost / piece)`.
- **Actual productive cycle (setup):**  
  `productive_seconds ÷ total_produced_qty`  
  (If `total_produced_qty == 0` → `None`, `data_quality = incomplete`, reason `ZERO_QUANTITY`.)
- **Cycle-time variance (setup):**  
  `variance_sec = actual_cycle_sec − standard_cycle_sec`  
  `variance_pct = (actual_cycle_sec − standard_cycle_sec) ÷ standard_cycle_sec × 100`
- **Batch direct machine cost (setup):**  
  `hourly_rate × (productive_seconds ÷ 3600)`
- **Physical direct cost / piece (setup):**  
  `batch_direct_cost ÷ total_produced_qty`
- **Part-level Revenue, Profit/(Loss) & Machine-Cost Margin:**  
  `revenue = final_accepted_qty × unit_selling_price_excl_gst`  
  `profit_loss = revenue − part_manufacturing_cost`  
  `machine_cost_margin_pct = profit_loss ÷ revenue × 100` (if `revenue == 0` → `None`, reason `ZERO_REVENUE`)

### Golden Test Vector (Must Pass Exactly)
| Setup | Rate | Standard Cycle | Standard Cost/pc | Actual Cycle | Actual Direct Cost/pc |
|---|---|---|---|---|---|
| CNC Setup 1 | ₹600/h | 60 s | **₹10.00** | 72 s | **₹12.00** |
| VMC Setup 1 | ₹480/h | 90 s | **₹12.00** | 100 s | **₹13.333333** (display **₹13.33**) |
| **Total** | — | — | **₹22.00** | — | **₹25.333333** (display **₹25.33**) |

At illustrative selling price **₹24.00/pc** (0 rejects, 100% accepted):
- Profit/(loss) per piece = `24.00 − 25.33 = −₹1.33` (loss **₹1.33/pc**).
- Machine-cost margin = `−1.333333 ÷ 24.00 × 100 = −5.56%` (from unrounded) / display `−₹1.33`.

---

## 4. Multi-Setup Reject Flow (Worked Example)

How rejects at earlier setups flow into final saleable cost:

- **Setup 1 (CNC, `sequence = 1`):** `total_produced = 100`, `accepted = 95`, `rejected = 5`, `rework = 0`.  
  Rate `₹600/h`, `productive_seconds = 7,200 s` (2.0 h).  
  `batch_direct_cost = 600 × 2.0 = ₹1,200.000000`.  
  Physical cost/pc = `1,200 ÷ 100 = ₹12.00`.
- **Setup 2 (VMC, `sequence = 2`, final routing operation):** `total_produced = 95`, `accepted = 90`, `rejected = 5`, `rework = 0`.  
  Rate `₹480/h`, `productive_seconds = 9,500 s`.  
  `batch_direct_cost = 480 × (9,500 ÷ 3,600) = ₹1,266.666667`.  
  Physical cost/pc = `1,266.666667 ÷ 95 = ₹13.333333`.
- **Part-level saleable cost (default `accepted_only_no_scrap_credit`):**  
  Total attributable batch direct cost = `1,200.000000 + 1,266.666667 = ₹2,466.666667` (display **₹2,466.67**).  
  `final_accepted_qty` (from Setup 2) = **90 pcs**.  
  `saleable_cost_per_piece = 2,466.666667 ÷ 90 = ₹27.407407` (display **₹27.41**).  
  *Notice:* the 5 pieces rejected at Setup 1 and the 5 pieces rejected at Setup 2 both reduce the final denominator from 100 to 90, automatically capturing the full cumulative cost of scrap.
- **Part-level revenue & profit at `₹24.00/pc`:**  
  `revenue = 90 × 24.00 = ₹2,160.00`  
  `profit_loss = 2,160.00 − 2,466.666667 = −₹306.666667` (display **(₹306.67)**)  
  *Incomplete guard:* If a part has 2 active routing operations and only Setup 1 has production runs in the selected period, the part summary flags `data_quality = incomplete` with reason `MISSING_ROUTING_OPERATION_RUNS` so partial setup cost is never misread as full part cost.

---

## 5. Quality & Rework Treatments (All Configurable Options)

Worked example inputs (single setup batch):  
`batch_cost = ₹1,200.00`, `total_produced = 100`, `accepted = 88`, `rejected = 7`, `rework = 5`, `scrap_value = ₹140.00`.

### A. `quality_cost_treatment`
| Option | Formula | Worked Result |
|---|---|---|
| `accepted_only_no_scrap_credit` *(assumed default)* | `batch_cost ÷ accepted_qty` | `1,200 ÷ 88 = ₹13.636364` (**₹13.64/pc**) |
| `accepted_only_net_scrap_value` | `(batch_cost − scrap_value) ÷ accepted_qty` | `(1,200 − 140) ÷ 88 = 1,060 ÷ 88 = ₹12.045455` (**₹12.05/pc**) |
| `total_produced_basis` | `batch_cost ÷ total_produced_qty` | `1,200 ÷ 100 = ₹12.000000` (**₹12.00/pc**) |

*Zero accepted guard:* If `accepted_qty == 0` under either `accepted_only_*` mode → `saleable_cost_per_piece = None`, `data_quality = incomplete`, reason `ZERO_ACCEPTED_QTY`.

### B. `rework_treatment`
| Option | Formula | Worked Result |
|---|---|---|
| `exclude_from_accepted` *(assumed default)* | Rework qty stays outside `accepted_qty`; full batch cost carried by `accepted_qty` until rework passes inspection in a later run. | `1,200 ÷ 88 = ₹13.64/pc` (rework pool = `₹0.00` separated) |
| `separate_rework_pool` | `rework_pool_cost = batch_cost × (rework_qty ÷ total_produced_qty)`; `saleable_cost_per_piece = (batch_cost − rework_pool_cost) ÷ accepted_qty`. Rework pool reported separately. | `rework_pool = 1,200 × 5/100 = ₹60.00`; saleable = `(1,200 − 60) ÷ 88 = ₹12.954545` (**₹12.95/pc**) |

---

## 6. Estimated Productive-Time Derivation (`productive_time_mode`)

Elapsed run duration is **never** silently treated as verified productive machining time.

| Option | Rule | Data Quality Label |
|---|---|---|
| `require_verified_else_estimated` *(assumed default)* | Use `productive_seconds` when supplied (`verified_reported`). If missing, derive `max(0, elapsed_seconds − overlapping_break_sec − setup_changeover_sec − prorated_downtime_sec)`. | `actual` if verified; **`estimated`** if derived |
| `require_verified_else_incomplete` | Use `productive_seconds` when supplied. If missing, do not compute actual cycle/cost. | `actual` if verified; **`incomplete`** (`MISSING_PRODUCTIVE_TIME`) |
| `elapsed_minus_recorded_deductions` | Always compute `max(0, elapsed_seconds − recorded_deductions)`. | **`estimated`** (`DERIVED_FROM_ELAPSED`) |

**Worked Example (`elapsed_minus_recorded_deductions`):**  
Run `06:00–10:00` → `elapsed_seconds = 14,400 s` (240 min).  
Overlapping shift break = `30 min (1,800 s)`, setup/changeover = `15 min (900 s)`, machine downtime overlap = `15 min (900 s)`.  
`derived_productive_seconds = 14,400 − (1,800 + 900 + 900) = 10,800 s` (180 min).  
Labelled `data_quality = estimated`, `productive_time_source = derived_minus_deductions`.

---

## 7. Downtime Cost, "Other" Category & Allocation (Dashboard B)

### Machine/Shift Downtime Cost
- `breakdown_cost = (breakdown_minutes ÷ 60) × hourly_rate`
- `blockage_cost = (blockage_minutes ÷ 60) × hourly_rate`
- `other_cost = (other_minutes ÷ 60) × hourly_rate`

### `other_downtime_policy`
| Option | Rule |
|---|---|
| `track_separately_exclude_from_allocation` *(assumed default)* | Breakdown + blockage are allocated in Dashboard B. `other` downtime cost is shown separately in shift/machine downtime tables and **excluded** from Dashboard B part allocation. |
| `include_other_in_downtime_allocation` | Breakdown + blockage + `other` are all allocated proportionally to eligible runs in Dashboard B. |

### `downtime_allocation_method`
- `proportional_productive_minutes` *(assumed default)*:  
  For each eligible run `i` on `(machine_id, production_date, shift_id)`:  
  `allocated_i = allocatable_downtime_cost × (productive_seconds_i ÷ Σ productive_seconds_eligible)`  
  (Breakdown, blockage, and optional other components are allocated with the exact same ratio.)
- `quantity_proportional`:  
  `allocated_i = allocatable_downtime_cost × (total_produced_qty_i ÷ Σ total_produced_qty_eligible)`

### `rate_basis` Double-Count Guard (per `machine_rates` row)
- If `machine_rate.includes_downtime_allowance == True`:  
  `allocated_breakdown_cost = 0`, `allocated_blockage_cost = 0`, `allocated_other_cost = 0`, `allocated_downtime_total = 0`.  
  Dashboard B equals Dashboard A, and a note `RATE_INCLUDES_DOWNTIME_ALLOWANCE` is recorded in `quality_notes_json`.

### `unallocated_downtime_policy`
- When `Σ productive_seconds_eligible == 0` (e.g., machine down all shift or no eligible runs uploaded):  
  Hold the entire `allocatable_downtime_cost` in `unallocated_downtime_losses` (keyed by `company_id, production_date, shift_id, machine_id`). **Never** dump it onto another shift or a later row.

### Worked Example — Multi-Part Split & Unallocated Case
Machine `VMC-05`, Shift A, `hourly_rate = ₹480/h`, `includes_downtime_allowance = False`.  
Downtime logged: `breakdown = 40 min (₹320.00)`, `blockage = 20 min (₹160.00)`, `other = 15 min (₹120.00)`.  
With default `track_separately_exclude_from_allocation`: `allocatable_downtime_cost = ₹480.00`.

- **Case 1 (two parts run):** P-100 (`7,200 s` = 120 min), P-200 (`3,600 s` = 60 min). Total = `10,800 s` (180 min).
  - P-100: breakdown `320 × 120/180 = ₹213.333333`, blockage `160 × 120/180 = ₹106.666667`, total **`₹320.000000`**.
  - P-200: breakdown `320 × 60/180 = ₹106.666667`, blockage `160 × 60/180 = ₹53.333333`, total **`₹160.000000`**.
  - Unallocated = **`₹0.00`**.  
  - Sum check: `320.00 + 160.00 + 0.00 = ₹480.00`.
- **Case 2 (zero eligible runs on shift):**
  - Allocated = `₹0.00`, Unallocated shift loss = **`₹480.00`**.  
  - Sum check: `0.00 + 480.00 = ₹480.00`.

---

## 8. Customer Price Tax Normalization (`price_tax_treatment`)

| Option | Formula | Worked Example (`price = ₹28.32`, `GST = 18%`) |
|---|---|---|
| `exclusive_of_gst` *(assumed default)* | `price_excl_gst = selling_price` | `₹28.32` |
| `inclusive_of_gst` | `price_excl_gst = selling_price ÷ (1 + gst_rate_pct ÷ 100)` | `28.32 ÷ 1.18 = ₹24.000000` (**₹24.00**) |

---

## 9. Machine Utilisation Formula

For a given `(machine_id, production_date, shift_id)` (or summed over a period):
- `shift_available_seconds = (nominal_minutes − break_minutes) × 60`
- `productive_utilisation_pct = total_productive_seconds ÷ shift_available_seconds × 100`
- `downtime_rate_pct = total_downtime_seconds ÷ shift_available_seconds × 100`
- *(If `shift_available_seconds == 0` → `None`.)*

---

## 10. Mandatory Costing Invariants (Automated Tests)

Every invariant below **must** be asserted in `backend/tests/test_costing_engine.py`:

1. **`INV-01` (Downtime Conservation):** `Σ allocated_downtime_total + unallocated_downtime_cost == total_machine_shift_allocatable_downtime_cost` (exact Decimal equality within `0.000001`).
2. **`INV-02` (Dashboard B − A Delta):** `Dashboard_B.manufacturing_cost − Dashboard_A.manufacturing_cost == Σ allocated_downtime_total` (only allocated downtime differs; productive cost, cycle variance, and revenue are identical).
3. **`INV-03` (Double-Count Prevention):** When `machine_rate.includes_downtime_allowance == True`, `Dashboard_B == Dashboard_A` and `allocated_downtime_total == Decimal("0")`.
4. **`INV-04` (Standard Cycle Immutability):** Changing downtime entries or allocation settings **never** alters `standard_cycle_sec` or `standard_cost_per_piece`.
5. **`INV-05` (No Double-Counted Revenue):** Multi-setup part revenue equals `final_op_accepted_qty × selling_price_excl_gst`, never summed across setup entries.
6. **`INV-06` (Decimal-Only Guarantee):** Static/runtime check verifying zero `float` values enter or exit `costing/engine.py`.
7. **`INV-07` (Rounding Consistency):** Batch totals computed from unrounded `NUMERIC(18,6)` line items equal exact sum rounded once.
8. **`INV-08` (Anti-Dump Guarantee):** Adding/removing a row ordering or having only a single row never pulls downtime from other shifts or parts.

---

## 11. Yield-Chained Saleable Cost per Piece (Gate 8a)

To prevent period/WIP mismatches (e.g., Setup 1 ran 1,000 pcs while Setup 2 only finished 600 pcs this week) from distorting saleable unit cost:

For each routing operation $i \in \{1 \dots k\}$ (ordered by `sequence`):
- **Stage yield:** $y_i = \text{accepted}_i \div \text{total\_produced}_i$ (if $\text{total\_produced}_i = 0$ → `incomplete`)
- **Stage physical cost/pc:** $c_i = \text{stage\_batch\_cost}_i \div \text{total\_produced}_i$
- **Cumulative downstream yield after stage $i$:** $Y_{i\to k} = \prod_{j=i}^{k} y_j$
- **Yield-chained saleable cost/pc:**
  $$\text{saleable\_cost\_per\_piece} = \sum_{i=1}^{k} \frac{c_i}{Y_{i\to k}}$$

**Verification on the exact multi-setup reject example (§4):**
- Setup 1: $c_1 = 1200/100 = 12.00$, $y_1 = 95/100 = 0.95$
- Setup 2: $c_2 = 1266.666667/95 = 13.333333$, $y_2 = 90/95$
- $Y_{1\to 2} = (95/100) \times (90/95) = 0.90$
- $Y_{2\to 2} = 90/95$
- Result: $(12.00 / 0.90) + (13.333333 / (90/95)) = 13.333333 + 14.074074 = 27.407407 \to$ **₹27.41** *(exact match!)*

---

## 12. Machine-Shift Capacity Reconciliation (Gate 8b)

For every `(machine_id, production_date, shift_id)`:
- $\text{available\_seconds} = (\text{nominal\_minutes} - \text{break\_minutes}) \times 60$
- $\text{unaccounted\_seconds} = \text{available\_seconds} - (\text{productive\_seconds} + \text{downtime\_seconds} + \text{setup\_seconds})$
- Monetised at the effective `hourly_rate`:
  $$\text{available\_cost} = \text{productive\_cost} + \text{downtime\_cost} + \text{setup\_cost} + \text{unaccounted\_cost}$$
  *(Exact equality invariant — flags negative `unaccounted_seconds` as `CAPACITY_OVER_REPORTED`.)*

---

## 13. Exact Cost Waterfall — Dashboard A & Dashboard B (Gate 8c & 8f)

- **Standard base cost (for actual produced qty):** `Σ (standard_cost_per_piece_i × total_produced_qty_i)`
- **Cycle-time variance impact:** `Σ ((actual_direct_cost_per_piece_i − standard_cost_per_piece_i) × total_produced_qty_i)`
  - *Exact identity:* `standard_base_cost + cycle_time_variance_impact == productive_direct_cost`
- **Rejection impact (memo / saleable impact):** `saleable_cost_total − physical_cost_of_accepted_units` (shown separately as scrap/yield loss attribution, **never double-added** on top of batch cost).
- **Dashboard A total manufacturing cost:** `standard_base_cost + cycle_time_variance_impact` (`== productive_direct_cost`).
- **Dashboard B total manufacturing cost:** `Dashboard A + allocated_breakdown_cost + allocated_blockage_cost [+ allocated_other_cost ONLY if policy=include_other_in_downtime_allocation] + unallocated_downtime_cost` (with **unallocated downtime** displayed as its own dedicated Dashboard B line item — Gate 8f).

---

## 14. Largest-Remainder Downtime Allocation (Gate 8d)

To ensure rounded downtime shares **sum exactly** to the rounded total allocatable downtime cost (zero `₹0.01` rounding drift, e.g., ₹100.00 split 3 equal ways → `₹33.34 + ₹33.33 + ₹33.33 = ₹100.00`):
1. Compute exact unrounded shares $s_i = T \times w_i / W$ scaled to target decimal units (e.g., paise = `10^2`).
2. Take floor $\lfloor s_i \rfloor$ and fractional remainder $r_i = s_i - \lfloor s_i \rfloor$.
3. Distribute leftover units $R = \text{round}(T) - \sum \lfloor s_i \rfloor$ one by one to the runs with the **largest remainder $r_i$** (deterministic tie-break: earliest `entry_id`).

---

## 15. Derived Productive-Time Proration & Cross-Setup Qty Check (Gate 8e)

- **Derived productive-time proration:** When shift-level break/downtime deductions must be subtracted across multiple runs in the same machine/shift without per-run timestamps, deduct in proportion to each run's `elapsed_seconds ÷ Σ elapsed_seconds` (using largest-remainder integer seconds so total deductions reconcile exactly).
- **Cross-setup quantity check:** For any consecutive active routing operations `(op_prev, op_next)` in the same batch/window, flag `CROSS_SETUP_QTY_EXCEEDED` if `op_next.total_produced_qty > op_prev.accepted_qty`.

---

## 16. `other` Downtime Documentation Alignment (Gate 8g)

- Default policy `other_downtime_policy = track_separately_exclude_from_allocation` **excludes** `other` downtime from Dashboard B part allocation (`allocated_other_cost = 0.00`).
- `other` downtime is included in Dashboard B **only** when a tenant explicitly switches to `include_other_in_downtime_allocation`.
