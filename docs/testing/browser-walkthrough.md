# CostForge v2 — Browser Walkthrough Script

> Execute locally against `http://localhost:5173` (UI) and `http://localhost:8000` (API). Mark each step `[PASS]` or `[FAIL]`.

## Part 1 — Company Admin (`admin@samarth.demo` / `ChangeMe!123`)
| # | Step | Expected Result | Status |
|---|---|---|---|
| 1 | Open `/login`, sign in as `admin@samarth.demo` | Redirects to `/dashboard`, no hardcoded demo banner in header | `[ ] PASS / [ ] FAIL` |
| 2 | Toggle Light → Dark theme | Entire UI switches cleanly with readable contrast | `[ ] PASS / [ ] FAIL` |
| 3 | Open `/masters/machines` | Lists 41 machines (9 CNC + 32 VMC); search filters cleanly | `[ ] PASS / [ ] FAIL` |
| 4 | Open `/masters/parts` | Create part `P-100`, add setups `OP10-CNC` (60s) & `OP20-VMC` (90s) | `[ ] PASS / [ ] FAIL` |
| 5 | Open `/masters/customers` | Create customer, add selling price `₹24.00` excl. GST for `P-100` | `[ ] PASS / [ ] FAIL` |
| 6 | Open `/production/import` | Upload `v2/backend/tests/fixtures/golden_production.csv` → Preview → Commit | `[ ] PASS / [ ] FAIL` |
| 7 | Click **Recalculate Period** for `2026-12-10` → `2026-12-10` | Success notice: 2 runs processed | `[ ] PASS / [ ] FAIL` |
| 8 | Open `/costing/direct?date_from=2026-12-10&date_to=2026-12-10` | Qty `100 pcs`, Standard `₹2,200.00`, Cost `₹2,533.33`, Revenue `₹2,400.00`, Profit `-₹133.33`, Margin `-5.56%` | `[ ] PASS / [ ] FAIL` |
| 9 | Upload `golden_downtime.csv` (30-min breakdown on `VMC-01`) → Recalculate `2026-12-10` | Success notice: 2 runs, 1 downtime record | `[ ] PASS / [ ] FAIL` |
| 10 | Open `/costing/downtime-allocated?date_from=2026-12-10&date_to=2026-12-10` | Cost `₹2,773.33`, Profit `-₹373.33`, Breakdown `₹240.00`, `B − A = ₹240.00` | `[ ] PASS / [ ] FAIL` |
| 11 | Click **Explain** on Dashboard A & B | Modal opens showing exact inputs & period | `[ ] PASS / [ ] FAIL` |
| 12 | Click **Export CSV** on Dashboard A & B | Downloads `.csv` with formula-injection protection | `[ ] PASS / [ ] FAIL` |
| 13 | Open `/advisor` → click **Run Rule Detection** | Detects cycle-time issue on `P-100` (`+20%`) without duplicates | `[ ] PASS / [ ] FAIL` |
| 14 | Open `/administration/users` & `/administration/audit` | Lists users; audit log records login, import, recalculate, export | `[ ] PASS / [ ] FAIL` |
| 15 | Open `/settings/company` | Shows costing policies & saves updates | `[ ] PASS / [ ] FAIL` |

## Part 2 — Production User (`shift@samarth.demo` / `ChangeMe!123`)
| # | Step | Expected Result | Status |
|---|---|---|---|
| 1 | Sign in as `shift@samarth.demo` | Redirects to `/production/import`; sidebar hides Dashboards, Customers, Advisor, Team, Audit, Settings | `[ ] PASS / [ ] FAIL` |
| 2 | Open `/masters/machines` | Lists machines with **no** hourly rate column, no `₹`, no Rates button | `[ ] PASS / [ ] FAIL` |
| 3 | Open `/masters/parts` | Lists parts with **no** customer price or `₹` | `[ ] PASS / [ ] FAIL` |
| 4 | Manually visit `/costing/direct` or `/masters/customers` | API returns `403 Forbidden`; no financial values rendered | `[ ] PASS / [ ] FAIL` |
| 5 | Upload a valid CSV or click **Preview** | Shows row counts/errors only; **zero** financial fields in Network tab | `[ ] PASS / [ ] FAIL` |
