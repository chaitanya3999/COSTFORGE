"""Pure, server-side file & row validator for CostForge production/downtime imports.

Implements all security & domain rules in docs/analysis/05-import-template-spec.md.
Never trusts browser file extensions.
"""

from __future__ import annotations

import csv
import hashlib
import io
import zipfile
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation

from .templates import DOWNTIME_REQUIRED_COLUMNS, PRODUCTION_REQUIRED_COLUMNS

ZIP_MAGIC = b"PK\x03\x04"
OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

REQUIRED_OOXML_ENTRIES = frozenset({"[Content_Types].xml", "xl/workbook.xml"})
VALID_DOWNTIME_CATEGORIES = frozenset({"breakdown", "blockage", "other"})


class FileValidationError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class RowIssue:
    row_number: int
    column_name: str | None
    severity: str  # error | warning | duplicate
    code: str
    message: str


@dataclass(frozen=True)
class ParsedProductionRow:
    row_number: int
    production_date: date
    shift_code: str
    machine_code: str
    part_code: str
    setup_code: str
    run_start: time
    run_end: time
    run_start_dt: datetime
    run_end_dt: datetime
    elapsed_seconds: int
    productive_seconds: int | None
    total_produced_qty: int
    accepted_qty: int
    rejected_qty: int
    rework_qty: int
    setup_changeover_seconds: int | None
    rejection_reason: str | None
    scrap_value: Decimal
    tool_changes: int | None
    material_cost: Decimal
    operator_note: str | None
    row_fingerprint: str
    raw_row: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class ParsedDowntimeRow:
    row_number: int
    production_date: date
    shift_code: str
    machine_code: str
    category: str
    duration_minutes: int
    reason_code: str | None
    reason_description: str | None
    raw_row: dict[str, str] = field(default_factory=dict)


def detect_and_validate_file(
    raw_bytes: bytes,
    *,
    max_bytes: int = 10 * 1024 * 1024,
    max_xlsx_uncompressed: int = 50 * 1024 * 1024,
    max_xlsx_ratio: int = 50,
    max_xlsx_entries: int = 100,
) -> str:
    """Validate raw file bytes by signature & structure (never by file extension).

    Returns detected format: 'xlsx', 'xls', or 'csv'.
    """
    if not raw_bytes:
        raise FileValidationError("EMPTY_FILE", "Uploaded file is empty")
    if len(raw_bytes) > max_bytes:
        raise FileValidationError("FILE_TOO_LARGE", f"File exceeds max size of {max_bytes} bytes")

    if raw_bytes.startswith(ZIP_MAGIC):
        _validate_xlsx_zip_structure(
            raw_bytes,
            max_uncompressed=max_xlsx_uncompressed,
            max_ratio=max_xlsx_ratio,
            max_entries=max_xlsx_entries,
        )
        return "xlsx"

    if raw_bytes.startswith(OLE2_MAGIC):
        return "xls"

    if b"\x00" in raw_bytes:
        raise FileValidationError("INVALID_FILE_SIGNATURE", "Binary file is not a valid CSV/XLS/XLSX")

    try:
        raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise FileValidationError("INVALID_ENCODING", "CSV must be valid UTF-8") from exc
    return "csv"


def _validate_xlsx_zip_structure(
    raw_bytes: bytes,
    *,
    max_uncompressed: int,
    max_ratio: int,
    max_entries: int,
) -> None:
    try:
        with zipfile.ZipFile(io.BytesIO(raw_bytes), "r") as zf:
            infos = zf.infolist()
            if len(infos) > max_entries:
                raise FileValidationError(
                    "ZIP_BOMB_SUSPECTED", f"Archive contains too many entries ({len(infos)})"
                )
            names = {info.filename for info in infos}
            total_uncompressed = 0
            for info in infos:
                lower = info.filename.lower()
                if lower.endswith((".zip", ".gz", ".tar", ".7z", ".rar")):
                    raise FileValidationError(
                        "ZIP_BOMB_SUSPECTED", "Nested archives are not allowed in XLSX uploads"
                    )
                if ".." in info.filename or info.filename.startswith("/"):
                    raise FileValidationError("INVALID_XLSX_STRUCTURE", "Unsafe path inside archive")
                total_uncompressed += info.file_size
                if info.compress_size > 0 and (info.file_size / info.compress_size) > max_ratio:
                    raise FileValidationError(
                        "ZIP_BOMB_SUSPECTED",
                        f"Excessive compression ratio in entry {info.filename}",
                    )
            if total_uncompressed > max_uncompressed:
                raise FileValidationError(
                    "ZIP_BOMB_SUSPECTED",
                    f"Uncompressed size exceeds limit ({max_uncompressed} bytes)",
                )
            if not REQUIRED_OOXML_ENTRIES.issubset(names):
                raise FileValidationError(
                    "INVALID_XLSX_STRUCTURE",
                    "ZIP file is missing required OOXML workbook metadata",
                )
            if not any(n.startswith("xl/worksheets/sheet") and n.endswith(".xml") for n in names):
                raise FileValidationError(
                    "INVALID_XLSX_STRUCTURE", "XLSX workbook contains no worksheet XML entries"
                )
    except zipfile.BadZipFile as exc:
        raise FileValidationError("INVALID_XLSX_STRUCTURE", "Corrupted ZIP/XLSX container") from exc


def parse_csv_rows(raw_bytes: bytes, *, max_rows: int = 10_000) -> tuple[list[str], list[dict[str, str]]]:
    text = raw_bytes.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise FileValidationError("MISSING_HEADERS", "CSV file has no header row")
    headers = [h.strip().lower() for h in reader.fieldnames if h is not None]
    rows: list[dict[str, str]] = []
    for row in reader:
        if len(rows) >= max_rows:
            raise FileValidationError("TOO_MANY_ROWS", f"File exceeds max limit of {max_rows} rows")
        normalized = {(k.strip().lower() if k else ""): (v.strip() if v is not None else "") for k, v in row.items()}
        if not any(normalized.values()):
            continue
        rows.append(normalized)
    return headers, rows


def parse_indian_date(raw: str) -> date:
    """Parse YYYY-MM-DD, DD/MM/YYYY, or DD-MM-YYYY. Rejects ambiguous MM/DD/YYYY."""
    text = raw.strip()
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    raise ValueError(
        f"Invalid date '{raw}'. Use YYYY-MM-DD, DD/MM/YYYY, or DD-MM-YYYY (MM/DD/YYYY rejected)."
    )


def parse_time_24h(raw: str) -> time:
    text = raw.strip()
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(text, fmt).time()
        except ValueError:
            continue
    raise ValueError(f"Invalid 24-hour time '{raw}'. Use HH:MM or HH:MM:SS.")


def compute_production_fingerprint(
    company_id: str,
    production_date: date,
    shift_code: str,
    machine_code: str,
    part_code: str,
    setup_code: str,
    run_start: time,
    run_end: time,
) -> str:
    payload = "|".join(
        [
            company_id,
            production_date.isoformat(),
            shift_code.upper(),
            machine_code.upper(),
            part_code.upper(),
            setup_code.upper(),
            run_start.strftime("%H:%M:%S"),
            run_end.strftime("%H:%M:%S"),
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _parse_int(raw: str, *, required: bool = False, default: int | None = None) -> int | None:
    if not raw.strip():
        if required:
            raise ValueError("Required integer value is blank")
        return default
    if "." in raw:
        raise ValueError(f"Expected integer, got decimal '{raw}'")
    return int(raw.strip())


def _parse_decimal(raw: str, *, default: Decimal = Decimal("0")) -> Decimal:
    if not raw.strip():
        return default
    try:
        val = Decimal(raw.strip())
    except InvalidOperation as exc:
        raise ValueError(f"Invalid decimal '{raw}'") from exc
    if val < 0:
        raise ValueError("Negative monetary value is not allowed")
    return val


def validate_production_rows(
    *,
    company_id: str,
    headers: list[str],
    raw_rows: list[dict[str, str]],
    valid_shifts: dict[str, int],  # shift_code -> nominal_minutes
    valid_machines: set[str],
    valid_parts: set[str],
    valid_part_setups: set[tuple[str, str]],
    existing_fingerprints: set[str] | None = None,
    existing_intervals: dict[tuple[date, str, str], list[tuple[datetime, datetime]]] | None = None,
    qty_reconciliation_mode: str = "strict_error",
) -> tuple[list[ParsedProductionRow], list[RowIssue]]:
    """Validate production rows for schema, domain codes, duplicates, overlaps & shift capacity."""
    issues: list[RowIssue] = []
    missing = [col for col in PRODUCTION_REQUIRED_COLUMNS if col not in headers]
    if missing:
        issues.append(
            RowIssue(
                row_number=1,
                column_name=missing[0],
                severity="error",
                code="MISSING_REQUIRED_COLUMN",
                message=f"Missing required columns: {', '.join(missing)}",
            )
        )
        return [], issues

    parsed: list[ParsedProductionRow] = []
    seen_fps: set[str] = set(existing_fingerprints or set())
    intervals: dict[tuple[date, str, str], list[tuple[datetime, datetime]]] = defaultdict(list)
    for key, vals in (existing_intervals or {}).items():
        intervals[key].extend(vals)
    elapsed_by_bucket: dict[tuple[date, str, str], int] = defaultdict(int)

    for idx, row in enumerate(raw_rows, start=2):
        row_errors = 0
        try:
            pdate = parse_indian_date(row.get("production_date", ""))
        except ValueError as exc:
            issues.append(RowIssue(idx, "production_date", "error", "INVALID_DATE", str(exc)))
            row_errors += 1
            continue

        shift_code = row.get("shift_code", "").upper()
        if shift_code not in valid_shifts:
            issues.append(RowIssue(idx, "shift_code", "error", "UNKNOWN_SHIFT", f"Unknown shift '{shift_code}'"))
            row_errors += 1

        machine_code = row.get("machine_code", "").upper()
        if machine_code not in valid_machines:
            issues.append(RowIssue(idx, "machine_code", "error", "UNKNOWN_MACHINE", f"Unknown machine '{machine_code}'"))
            row_errors += 1

        part_code = row.get("part_code", "").upper()
        if part_code not in valid_parts:
            issues.append(RowIssue(idx, "part_code", "error", "UNKNOWN_PART", f"Unknown part '{part_code}'"))
            row_errors += 1

        setup_code = row.get("setup_code", "").upper()
        if (part_code, setup_code) not in valid_part_setups:
            issues.append(
                RowIssue(
                    idx,
                    "setup_code",
                    "error",
                    "UNKNOWN_SETUP",
                    f"Setup '{setup_code}' not found for part '{part_code}'",
                )
            )
            row_errors += 1

        try:
            rstart = parse_time_24h(row.get("run_start", ""))
            rend = parse_time_24h(row.get("run_end", ""))
            start_dt = datetime.combine(pdate, rstart)
            end_dt = datetime.combine(pdate, rend)
            if end_dt < start_dt:
                end_dt += timedelta(days=1)
            elapsed_sec = int((end_dt - start_dt).total_seconds())
            if elapsed_sec <= 0:
                raise ValueError("run_end cannot equal run_start")
        except ValueError as exc:
            issues.append(RowIssue(idx, "run_start", "error", "INVALID_TIME", str(exc)))
            row_errors += 1
            continue

        try:
            prod_sec = _parse_int(row.get("productive_seconds", ""), required=False, default=None)
            if prod_sec is not None and (prod_sec < 0 or prod_sec > elapsed_sec):
                raise ValueError(f"productive_seconds must be between 0 and {elapsed_sec}")
            setup_sec = _parse_int(row.get("setup_changeover_seconds", ""), required=False, default=None)
            if setup_sec is not None and (setup_sec < 0 or setup_sec > elapsed_sec):
                raise ValueError(f"setup_changeover_seconds must be between 0 and {elapsed_sec}")
            total_qty = int(_parse_int(row.get("total_produced_qty", ""), required=True) or 0)
            acc_qty = int(_parse_int(row.get("accepted_qty", ""), required=True) or 0)
            rej_qty = int(_parse_int(row.get("rejected_qty", ""), required=True) or 0)
            rw_qty = int(_parse_int(row.get("rework_qty", ""), required=False, default=0) or 0)
            tool_changes = _parse_int(row.get("tool_changes", ""), required=False, default=None)
            if min(total_qty, acc_qty, rej_qty, rw_qty) < 0:
                raise ValueError("Quantities cannot be negative")
            scrap_val = _parse_decimal(row.get("scrap_value", ""))
            mat_cost = _parse_decimal(row.get("material_cost", ""))
        except ValueError as exc:
            issues.append(RowIssue(idx, "quantities", "error", "INVALID_QUANTITY", str(exc)))
            row_errors += 1
            continue

        if acc_qty + rej_qty + rw_qty != total_qty:
            sev = "error" if qty_reconciliation_mode == "strict_error" else "warning"
            issues.append(
                RowIssue(
                    idx,
                    "total_produced_qty",
                    sev,
                    "QTY_RECONCILIATION_MISMATCH",
                    f"accepted({acc_qty}) + rejected({rej_qty}) + rework({rw_qty}) != total({total_qty})",
                )
            )
            if sev == "error":
                row_errors += 1

        if row_errors > 0:
            continue

        fp = compute_production_fingerprint(
            company_id, pdate, shift_code, machine_code, part_code, setup_code, rstart, rend
        )
        if fp in seen_fps:
            issues.append(
                RowIssue(idx, "run_start", "duplicate", "DUPLICATE_ROW", "Duplicate production run detected")
            )
            continue

        bucket = (pdate, shift_code, machine_code)
        # Overlap check against intra-file & committed intervals
        overlaps = any(
            start_dt < ex_end and end_dt > ex_start for ex_start, ex_end in intervals[bucket]
        )
        if overlaps:
            issues.append(
                RowIssue(
                    idx,
                    "run_start",
                    "error",
                    "OVERLAPPING_RUN",
                    f"Run {rstart}-{rend} overlaps another run on {machine_code} ({shift_code})",
                )
            )
            continue

        # Shift capacity check
        nominal_sec = valid_shifts[shift_code] * 60
        if elapsed_by_bucket[bucket] + elapsed_sec > nominal_sec:
            issues.append(
                RowIssue(
                    idx,
                    "run_end",
                    "error",
                    "EXCEEDS_SHIFT_CAPACITY",
                    f"Total run elapsed time exceeds {shift_code} capacity ({nominal_sec}s)",
                )
            )
            continue

        seen_fps.add(fp)
        intervals[bucket].append((start_dt, end_dt))
        elapsed_by_bucket[bucket] += elapsed_sec

        parsed.append(
            ParsedProductionRow(
                row_number=idx,
                production_date=pdate,
                shift_code=shift_code,
                machine_code=machine_code,
                part_code=part_code,
                setup_code=setup_code,
                run_start=rstart,
                run_end=rend,
                run_start_dt=start_dt,
                run_end_dt=end_dt,
                elapsed_seconds=elapsed_sec,
                productive_seconds=prod_sec,
                total_produced_qty=total_qty,
                accepted_qty=acc_qty,
                rejected_qty=rej_qty,
                rework_qty=rw_qty,
                setup_changeover_seconds=setup_sec,
                rejection_reason=(row.get("rejection_reason") or None),
                scrap_value=scrap_val,
                tool_changes=tool_changes,
                material_cost=mat_cost,
                operator_note=(row.get("operator_note") or None),
                row_fingerprint=fp,
                raw_row=row,
            )
        )

    return parsed, issues


def validate_downtime_rows(
    *,
    headers: list[str],
    raw_rows: list[dict[str, str]],
    valid_shifts: dict[str, int],
    valid_machines: set[str],
    existing_keys: set[tuple[date, str, str, str, str | None]] | None = None,
) -> tuple[list[ParsedDowntimeRow], list[RowIssue]]:
    """Validate downtime rows (once per machine per shift; NULLS NOT DISTINCT semantics)."""
    issues: list[RowIssue] = []
    missing = [col for col in DOWNTIME_REQUIRED_COLUMNS if col not in headers]
    if missing:
        issues.append(
            RowIssue(
                row_number=1,
                column_name=missing[0],
                severity="error",
                code="MISSING_REQUIRED_COLUMN",
                message=f"Missing required columns: {', '.join(missing)}",
            )
        )
        return [], issues

    parsed: list[ParsedDowntimeRow] = []
    seen_keys: set[tuple[date, str, str, str, str | None]] = set(existing_keys or set())
    minutes_by_bucket: dict[tuple[date, str, str], int] = defaultdict(int)

    for idx, row in enumerate(raw_rows, start=2):
        try:
            pdate = parse_indian_date(row.get("production_date", ""))
        except ValueError as exc:
            issues.append(RowIssue(idx, "production_date", "error", "INVALID_DATE", str(exc)))
            continue

        shift_code = row.get("shift_code", "").upper()
        if shift_code not in valid_shifts:
            issues.append(RowIssue(idx, "shift_code", "error", "UNKNOWN_SHIFT", f"Unknown shift '{shift_code}'"))
            continue

        machine_code = row.get("machine_code", "").upper()
        if machine_code not in valid_machines:
            issues.append(RowIssue(idx, "machine_code", "error", "UNKNOWN_MACHINE", f"Unknown machine '{machine_code}'"))
            continue

        category = row.get("category", "").strip().lower()
        if category not in VALID_DOWNTIME_CATEGORIES:
            issues.append(
                RowIssue(
                    idx,
                    "category",
                    "error",
                    "INVALID_CATEGORY",
                    f"Category must be breakdown, blockage, or other (got '{category}')",
                )
            )
            continue

        try:
            dur_min = int(_parse_int(row.get("duration_minutes", ""), required=True) or 0)
            if dur_min <= 0:
                raise ValueError("duration_minutes must be > 0")
        except ValueError as exc:
            issues.append(RowIssue(idx, "duration_minutes", "error", "INVALID_DURATION", str(exc)))
            continue

        reason_code_raw = row.get("reason_code", "").strip()
        reason_code = reason_code_raw.upper() if reason_code_raw else None
        key = (pdate, shift_code, machine_code, category, reason_code)
        if key in seen_keys:
            issues.append(
                RowIssue(
                    idx,
                    "reason_code",
                    "duplicate",
                    "DUPLICATE_DOWNTIME_ENTRY",
                    "Duplicate machine/shift/category/reason downtime record (NULLS NOT DISTINCT)",
                )
            )
            continue

        bucket = (pdate, shift_code, machine_code)
        if minutes_by_bucket[bucket] + dur_min > valid_shifts[shift_code]:
            issues.append(
                RowIssue(
                    idx,
                    "duration_minutes",
                    "error",
                    "DOWNTIME_EXCEEDS_SHIFT",
                    f"Downtime exceeds {shift_code} capacity ({valid_shifts[shift_code]} min)",
                )
            )
            continue

        seen_keys.add(key)
        minutes_by_bucket[bucket] += dur_min
        parsed.append(
            ParsedDowntimeRow(
                row_number=idx,
                production_date=pdate,
                shift_code=shift_code,
                machine_code=machine_code,
                category=category,
                duration_minutes=dur_min,
                reason_code=reason_code,
                reason_description=(row.get("reason_description") or None),
                raw_row=row,
            )
        )

    return parsed, issues
