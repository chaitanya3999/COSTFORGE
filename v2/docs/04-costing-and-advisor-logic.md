# CostForge v2 — 04 BigInt Decimal Costing & AI Advisor Logic

> Full mathematical spec: [`../../docs/analysis/04-costing-specification.md`](../../docs/analysis/04-costing-specification.md)

---

## 1. Exact Fixed-Point `Dec` Engine (`src/costing/decimal.ts`)

- **Why BigInt:** Avoids IEEE-754 float errors (`0.1 + 0.2 !== 0.3`).
- **Precision:** Every `Dec` holds a `bigint` scaled by `10^12`. Intermediate values quantize to 6 decimals (`NUMERIC(18,6)`). Display totals sum unrounded intermediates and round once (`ROUND_HALF_UP` or `ROUND_HALF_EVEN`).
- **Strict float guard (`INV-06`):** `Dec.from(25.33)` and `assertNoFloat(25.33)` throw `TypeError`.

---

## 2. Verified Engine Behaviors (`tests/costing.test.ts` — 5/5 PASS)

1. **Golden Two-Setup Vector (PDF p. 3):** CNC `₹600/h`, std `60s` → `₹10.00`, actual `72s` → `₹12.00`; VMC `₹480/h`, std `90s` → `₹12.00`, actual `100s` → `₹13.33`; total std `₹22.00`, actual `₹25.33`; price `₹24.00` → loss **`₹1.33/pc`**, margin **`-5.56%`**.
2. **Multi-Setup Reject Flow (`INV-05`):** Revenue uses final routing op `accepted_qty = 90` (`₹2,160.00`), never summed across setups.
3. **Downtime Conservation (`INV-01`), B − A Delta (`INV-02`), Rate-Basis Guard (`INV-03`):** Exact reconciliation; `other` excluded by default; zero allocation when `includes_downtime_allowance = true`.
4. **Rounding & Unrounded Sums (`INV-07`):** `10.005` → `10.01` (`HALF_UP`) / `10.00` (`HALF_EVEN`); `3 × 13.333333` → `40.00` (not `39.99`).
5. **Quality/Rework, Precedence, GST, Overnight Shifts & Utilisation:** Machine-specific override > operation default; `28.32 ÷ 1.18 = 24.00`; `22:00 → 06:00 = 28,800s`; `40.00%` productive utilisation, `13.33%` downtime rate.

---

## 3. Advisor & Import Helpers (`tests/advisor_and_imports.test.ts` — 3/3 PASS)

- Deterministic cycle-time detection (`+10%` med / `+20%` high), SHA-256 alert fingerprinting, deduplication (`new` / `suppress` / `worsening` ≥ `5%`).
- Prompt-injection defence (`sanitizeUntrustedText`, `<UNTRUSTED_DATA>` delimiters).
- Numeric output validator (`validateLlmNumbersAgainstSource`) rejecting hallucinated numbers (`999`) and falling back to deterministic template (`fallback_template`).
- CSV formula-injection guard (`sanitizeCsvCell`), Indian date parsing (`DD/MM/YYYY`, `YYYY-MM-DD`, rejects ambiguous `MM/DD/YYYY`), SHA-256 production fingerprint.
