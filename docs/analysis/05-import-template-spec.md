# 05 — Import Template & Validation Specification

> **Phase 0 Deliverable — Ingestion Contract**  
> Defines the exact CSV / XLSX / XLS schemas, accepted date/time formats, duplicate fingerprints, server-side structural/security checks, overlapping-run and shift-capacity validation, and the void/correct-batch workflow.  
> **Note:** All sample values below are illustrative only. Default limits marked *(assumed)* are admin/env-configurable.

---

## 1. File-Level Security & Structural Validation (Server-Side)

Browser file extensions are **never** trusted. Every uploaded file passes these checks **before** row parsing:

| Check | Rule | Rejection Code |
|---|---|---|
| **Max upload size** | `10 MB` *(assumed default; configurable via `MAX_IMPORT_BYTES`)* | `FILE_TOO_LARGE` |
| **Max row count** | `10,000` data rows per batch *(assumed default; `MAX_IMPORT_ROWS`)* | `TOO_MANY_ROWS` |
| **Magic bytes / format check** | `.xlsx`: ZIP header `PK\x03\x04` **and** verified OOXML entries (`[Content_Types].xml`, `xl/workbook.xml`, `xl/worksheets/sheet*.xml`). `.xls`: OLE2 header `\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1`. `.csv`: valid UTF-8 (with optional BOM), no null bytes. | `INVALID_FILE_SIGNATURE` / `INVALID_XLSX_STRUCTURE` |
| **Zip-bomb protection (`.xlsx`)** | Reject if uncompressed total size > `50 MB` *(assumed)*, compression ratio > `50:1` *(assumed)*, nested archives exist, or archive contains > `100` entries. | `ZIP_BOMB_SUSPECTED` |
| **CSV formula-injection guard** | On template/error/report exports, prefix cell strings starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with a single quote `'`. | Applied on export |
| **Header matching** | Required headers must be present (case-insensitive, trimmed). Unknown extra columns produce a `warning` (never silently mapped). | `MISSING_REQUIRED_COLUMN` |

---

## 2. Accepted Date & Time Formats

| Field Type | Accepted Formats | Notes |
|---|---|---|
| **Date (`production_date`)** | `YYYY-MM-DD` (canonical, ISO-8601), `DD/MM/YYYY`, `DD-MM-YYYY` | Ambiguous `MM/DD/YYYY` is **rejected** to avoid day/month swaps in Indian plant data. Stored as PostgreSQL `DATE`. |
| **Time (`run_start`, `run_end`)** | `HH:MM` or `HH:MM:SS` (24-hour clock) | For overnight shifts (e.g., Shift C `22:00–06:00`), if `run_end < run_start`, `run_end` is interpreted on `production_date + 1 day`; `production_date` stays the shift-start date. |
| **Decimal money / quantities** | Standard digits with optional `.` decimal (no commas inside CSV numbers; strip commas only in XLSX formatted numeric cells) | Parsed directly into `Decimal` or `int`, **never** `float`. |
| **Blank optional fields** | Empty string `""` or whitespace | Stored as SQL `NULL`. |

---

## 3. Production Report Template (`production`)

Exact CSV/XLSX header names (`template_version = 1`):

| Column | Type | Required | Constraints / Validation |
|---|---|---|---|
| `production_date` | `DATE` | **Yes** | Accepted date format; cannot be in the future beyond tenant grace (default 0 days). |
| `shift_code` | `STRING` | **Yes** | Must match an active `shifts.code` in tenant. |
| `machine_code` | `STRING` | **Yes** | Must match an active `machines.code` in tenant, active on `production_date`, and **eligible** for the routing operation (warning or error per setting; *assumed default: error*). |
| `part_code` | `STRING` | **Yes** | Must match an active `parts.code` in tenant. |
| `setup_code` | `STRING` | **Yes** | Must match an active `routing_operations.setup_code` for that part effective on `production_date`. |
| `run_start` | `TIME` | **Yes** | 24-hour `HH:MM[:SS]`. |
| `run_end` | `TIME` | **Yes** | 24-hour `HH:MM[:SS]`; must not equal `run_start` (`elapsed_seconds > 0`). |
| `productive_seconds` | `INT` | No | Integer `>= 0` and `<= elapsed_seconds`. If blank, run is marked `estimated` (or `incomplete` per `productive_time_mode`). |
| `total_produced_qty` | `INT` | **Yes** | Integer `>= 0`. If `0`, costing marks `incomplete` (`ZERO_QUANTITY`). |
| `accepted_qty` | `INT` | **Yes** | Integer `>= 0`. |
| `rejected_qty` | `INT` | **Yes** | Integer `>= 0`. |
| `rework_qty` | `INT` | No | Integer `>= 0` (defaults to `0`). |
| `setup_changeover_seconds` | `INT` | No | Integer `>= 0` and `<= elapsed_seconds`. |
| `rejection_reason` | `STRING` | No | Max 500 chars. Treated as **untrusted text** by Advisor LLM. |
| `scrap_value` | `DECIMAL(18,6)` | No | `>= 0`. |
| `tool_changes` | `INT` | No | Integer `>= 0`. |
| `material_cost` | `DECIMAL(18,6)` | No | `>= 0`. |
| `operator_note` | `STRING` | No | Max 500 chars. Treated as **untrusted text** by Advisor LLM. |

### Quantity, Overlap & Shift-Capacity Rules
1. **Quantity reconciliation:** `accepted_qty + rejected_qty + rework_qty == total_produced_qty` (per `qty_reconciliation_mode`: *assumed default `strict_error`*).
2. **Overlapping-run validation:** Two non-voided `production_entries` on the same `(company_id, production_date, shift_id, machine_id)` **must not** have overlapping `[run_start_ts, run_end_ts)` intervals (checked both intra-file and against committed DB rows). Error code: `OVERLAPPING_RUN`.
3. **Shift-capacity validation:** Sum of `elapsed_seconds` across all runs on the same `(machine_id, production_date, shift_id)` must not exceed `shift.nominal_minutes × 60` (error code `EXCEEDS_SHIFT_CAPACITY`). Sum of `productive_seconds` must not exceed `(nominal_minutes − break_minutes) × 60`.
4. **Duplicate fingerprint (`production_entries`):**  
   `SHA-256(company_id | production_date | shift_code | machine_code | part_code | setup_code | run_start | run_end)`  
   Enforced via unique partial index `WHERE voided_at IS NULL` in PostgreSQL.

---

## 4. Downtime Report Template (`downtime`)

Exact CSV/XLSX header names (`template_version = 1`):

| Column | Type | Required | Constraints / Validation |
|---|---|---|---|
| `production_date` | `DATE` | **Yes** | Shift-start date (`YYYY-MM-DD`, `DD/MM/YYYY`, or `DD-MM-YYYY`). |
| `shift_code` | `STRING` | **Yes** | Must match an active `shifts.code` in tenant. |
| `machine_code` | `STRING` | **Yes** | Must match an active `machines.code` in tenant. |
| `category` | `ENUM` | **Yes** | `breakdown`, `blockage`, or `other` (lowercase/trimmed). |
| `duration_minutes` | `INT` | **Yes** | Integer `> 0` and `<= shift.nominal_minutes`. |
| `reason_code` | `STRING` | No | Max 64 chars (empty treated as `UNSPECIFIED` or `NULL`; unique constraint uses **`NULLS NOT DISTINCT`** so duplicate blank-reason rows are still blocked!). |
| `reason_description` | `STRING` | No | Max 500 chars. Treated as **untrusted text** by Advisor LLM. |

### Once-Per-Machine-Per-Shift & Capacity Rules
1. **Uniqueness:** PostgreSQL unique partial index on `(company_id, production_date, shift_id, machine_id, category, reason_code) NULLS NOT DISTINCT WHERE voided_at IS NULL`.
2. **Shift-capacity check:** Total `duration_minutes` across all downtime entries for `(machine_id, production_date, shift_id)` must not exceed `shift.nominal_minutes` (`DOWNTIME_EXCEEDS_SHIFT`).
3. **Production + Downtime warning:** If `total_productive_seconds + total_downtime_seconds > shift.nominal_minutes × 60`, emit `warning` `PRODUCTIVE_PLUS_DOWNTIME_EXCEEDS_SHIFT`.

---

## 5. Void & Correct-Batch Flow

Committed `import_batches` are **never hard-deleted**. To fix an erroneous upload:

1. **Void batch (`POST /api/v1/imports/{batch_id}/void`):**  
   - Requires `company_admin` or `owner_super_admin` (plus mandatory `reason` string).
   - Marks `import_batches.status = 'voided'`, sets `voided_at` / `voided_by` / `void_reason`.
   - Soft-voids all child `production_entries` or `downtime_entries` (`voided_at = NOW()`), freeing their duplicate fingerprints and overlapping intervals for a clean re-upload.
   - Marks affected `costing_results` as `superseded_at = NOW()` and triggers recalculation for affected `(machine_id, production_date, shift_id)` buckets (so downtime re-allocates cleanly).
   - Writes an immutable entry to `audit_logs`.
2. **Correct batch (`POST /api/v1/imports/{batch_id}/correct`):**  
   - Upload a replacement file referencing `replaces_batch_id = batch_id`.
   - Preview runs against the state *with the old batch logically excluded*; on commit, the old batch is atomically voided and the new batch committed in a single PostgreSQL transaction.

---

## 6. Production-User Redaction on Import Responses

When `role == production_user`:
- `preview` and `commit` responses return **only** upload status, row counts, row-level validation errors/warnings, and batch metadata.
- Responses **never** include machine hourly rates, customer selling prices, direct/downtime costs, revenue, profit, margins, or costing calculation results.
- Automated test `test_production_user_no_financial_fields_anywhere` recursively scans every JSON response returned to `production_user` for forbidden financial keys.
