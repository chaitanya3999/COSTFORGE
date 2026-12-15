"""Downloadable import templates & CSV formula-injection guard."""

from __future__ import annotations

import csv
import io

PRODUCTION_REQUIRED_COLUMNS: tuple[str, ...] = (
    "production_date",
    "shift_code",
    "machine_code",
    "part_code",
    "setup_code",
    "run_start",
    "run_end",
    "total_produced_qty",
    "accepted_qty",
    "rejected_qty",
)

PRODUCTION_OPTIONAL_COLUMNS: tuple[str, ...] = (
    "productive_seconds",
    "rework_qty",
    "setup_changeover_seconds",
    "rejection_reason",
    "scrap_value",
    "tool_changes",
    "material_cost",
    "operator_note",
)

PRODUCTION_ALL_COLUMNS: tuple[str, ...] = (
    *PRODUCTION_REQUIRED_COLUMNS[:7],
    "productive_seconds",
    *PRODUCTION_REQUIRED_COLUMNS[7:],
    *PRODUCTION_OPTIONAL_COLUMNS[1:],
)

DOWNTIME_REQUIRED_COLUMNS: tuple[str, ...] = (
    "production_date",
    "shift_code",
    "machine_code",
    "category",
    "duration_minutes",
)

DOWNTIME_OPTIONAL_COLUMNS: tuple[str, ...] = (
    "reason_code",
    "reason_description",
)

DOWNTIME_ALL_COLUMNS: tuple[str, ...] = (*DOWNTIME_REQUIRED_COLUMNS, *DOWNTIME_OPTIONAL_COLUMNS)

_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def sanitize_csv_cell(value: object) -> str:
    """Prevent CSV formula injection on exported reports/templates."""
    text = "" if value is None else str(value)
    if text.startswith(_FORMULA_PREFIXES):
        return f"'{text}"
    return text


def generate_template_csv(import_type: str) -> str:
    """Return a UTF-8 CSV template for 'production' or 'downtime'."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    if import_type == "production":
        writer.writerow(PRODUCTION_ALL_COLUMNS)
        writer.writerow(
            [
                "2026-12-14",
                "SHIFT-A",
                "CNC-01",
                "P-100",
                "CNC-S1",
                "06:00",
                "08:00",
                "6000",
                "100",
                "95",
                "5",
                "0",
                "300",
                "Surface finish",
                "0",
                "1",
                "0",
                "Illustrative row — replace with real shift data",
            ]
        )
    elif import_type == "downtime":
        writer.writerow(DOWNTIME_ALL_COLUMNS)
        writer.writerow(
            [
                "2026-12-14",
                "SHIFT-A",
                "VMC-05",
                "breakdown",
                "40",
                "SPINDLE-ALARM",
                "Illustrative row — replace with real downtime reason",
            ]
        )
    else:
        raise ValueError(f"Unsupported import_type: {import_type!r}")
    return buf.getvalue()
