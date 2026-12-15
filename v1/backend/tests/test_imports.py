"""Unit tests for Phase 1c import validation, templates & security checks."""

from __future__ import annotations

import io
import sys
import unittest
import zipfile
from datetime import date, datetime, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.imports.templates import generate_template_csv, sanitize_csv_cell
from app.imports.validator import (
    FileValidationError,
    detect_and_validate_file,
    parse_csv_rows,
    parse_indian_date,
    validate_downtime_rows,
    validate_production_rows,
)


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


class TestImportsValidator(unittest.TestCase):
    def setUp(self) -> None:
        self.shifts = {"SHIFT-A": 480, "SHIFT-C": 480}
        self.machines = {"CNC-01", "VMC-05"}
        self.parts = {"P-100"}
        self.part_setups = {("P-100", "CNC-S1"), ("P-100", "VMC-S1")}

    def test_csv_template_and_formula_injection_guard(self) -> None:
        prod_csv = generate_template_csv("production")
        dt_csv = generate_template_csv("downtime")
        self.assertIn("production_date", prod_csv)
        self.assertIn("category", dt_csv)
        self.assertEqual(sanitize_csv_cell("=SUM(A1:A2)"), "'=SUM(A1:A2)")
        self.assertEqual(sanitize_csv_cell("+cmd"), "'+cmd")
        self.assertEqual(sanitize_csv_cell("normal"), "normal")

    def test_magic_bytes_and_xlsx_structure(self) -> None:
        # Valid minimal CSV
        self.assertEqual(detect_and_validate_file(b"a,b\n1,2\n"), "csv")
        # Spoofed binary
        with self.assertRaises(FileValidationError) as ctx:
            detect_and_validate_file(b"\x89PNG\r\n\x1a\n\x00\x00")
        self.assertEqual(ctx.exception.code, "INVALID_FILE_SIGNATURE")

        # Valid OOXML zip
        good_xlsx = _make_zip(
            {
                "[Content_Types].xml": b"<Types/>",
                "xl/workbook.xml": b"<workbook/>",
                "xl/worksheets/sheet1.xml": b"<worksheet/>",
            }
        )
        self.assertEqual(detect_and_validate_file(good_xlsx), "xlsx")

        # Zip missing workbook metadata
        bad_zip = _make_zip({"random.txt": b"hello"})
        with self.assertRaises(FileValidationError) as ctx2:
            detect_and_validate_file(bad_zip)
        self.assertEqual(ctx2.exception.code, "INVALID_XLSX_STRUCTURE")

        # Nested archive blocked
        nested_zip = _make_zip(
            {
                "[Content_Types].xml": b"<Types/>",
                "xl/workbook.xml": b"<workbook/>",
                "xl/worksheets/sheet1.xml": b"<worksheet/>",
                "evil.zip": b"PK\x03\x04",
            }
        )
        with self.assertRaises(FileValidationError) as ctx3:
            detect_and_validate_file(nested_zip)
        self.assertEqual(ctx3.exception.code, "ZIP_BOMB_SUSPECTED")

        # High compression ratio blocked
        bomb = _make_zip(
            {
                "[Content_Types].xml": b"<Types/>",
                "xl/workbook.xml": b"<workbook/>",
                "xl/worksheets/sheet1.xml": b"0" * 200_000,
            }
        )
        with self.assertRaises(FileValidationError) as ctx4:
            detect_and_validate_file(bomb, max_xlsx_ratio=20)
        self.assertEqual(ctx4.exception.code, "ZIP_BOMB_SUSPECTED")

    def test_file_size_and_row_limits(self) -> None:
        with self.assertRaises(FileValidationError) as ctx:
            detect_and_validate_file(b"a,b\n1,2\n", max_bytes=4)
        self.assertEqual(ctx.exception.code, "FILE_TOO_LARGE")

        csv_bytes = b"col\n" + b"val\n" * 5
        with self.assertRaises(FileValidationError) as ctx2:
            parse_csv_rows(csv_bytes, max_rows=3)
        self.assertEqual(ctx2.exception.code, "TOO_MANY_ROWS")

    def test_date_formats_and_ambiguous_rejected(self) -> None:
        self.assertEqual(parse_indian_date("2026-12-14"), date(2026, 12, 14))
        self.assertEqual(parse_indian_date("14/12/2026"), date(2026, 12, 14))
        self.assertEqual(parse_indian_date("14-12-2026"), date(2026, 12, 14))
        with self.assertRaises(ValueError):
            parse_indian_date("12/14/2026")  # Ambiguous MM/DD/YYYY rejected

    def test_production_validation_duplicates_overlaps_capacity(self) -> None:
        csv_text = (
            "production_date,shift_code,machine_code,part_code,setup_code,run_start,run_end,"
            "productive_seconds,total_produced_qty,accepted_qty,rejected_qty\n"
            "2026-12-14,SHIFT-A,CNC-01,P-100,CNC-S1,06:00,08:00,6000,100,95,5\n"
            "2026-12-14,SHIFT-A,CNC-01,P-100,CNC-S1,06:00,08:00,6000,100,95,5\n"  # duplicate
            "2026-12-14,SHIFT-A,CNC-01,P-100,CNC-S1,07:00,09:00,6000,100,95,5\n"  # overlaps
            "2026-12-14,SHIFT-A,CNC-01,P-100,CNC-S1,08:00,10:00,6000,100,90,5\n"  # qty mismatch
            "2026-12-14,SHIFT-C,VMC-05,P-100,VMC-S1,22:00,06:00,25000,200,198,2\n"  # valid overnight
        )
        headers, raw_rows = parse_csv_rows(csv_text.encode("utf-8"))
        parsed, issues = validate_production_rows(
            company_id="co-1",
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts=self.shifts,
            valid_machines=self.machines,
            valid_parts=self.parts,
            valid_part_setups=self.part_setups,
        )
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[1].elapsed_seconds, 28800)  # overnight shift
        codes = {i.code for i in issues}
        self.assertIn("DUPLICATE_ROW", codes)
        self.assertIn("OVERLAPPING_RUN", codes)
        self.assertIn("QTY_RECONCILIATION_MISMATCH", codes)

    def test_production_existing_db_overlap_rejected(self) -> None:
        csv_text = (
            "production_date,shift_code,machine_code,part_code,setup_code,run_start,run_end,"
            "total_produced_qty,accepted_qty,rejected_qty\n"
            "2026-12-14,SHIFT-A,CNC-01,P-100,CNC-S1,07:00,09:00,50,50,0\n"
        )
        headers, raw_rows = parse_csv_rows(csv_text.encode("utf-8"))
        existing_intervals = {
            (date(2026, 12, 14), "SHIFT-A", "CNC-01"): [
                (datetime(2026, 12, 14, 6, 0), datetime(2026, 12, 14, 8, 0))
            ]
        }
        parsed, issues = validate_production_rows(
            company_id="co-1",
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts=self.shifts,
            valid_machines=self.machines,
            valid_parts=self.parts,
            valid_part_setups=self.part_setups,
            existing_intervals=existing_intervals,
        )
        self.assertEqual(len(parsed), 0)
        self.assertEqual(issues[0].code, "OVERLAPPING_RUN")

    def test_downtime_nulls_not_distinct_and_capacity(self) -> None:
        csv_text = (
            "production_date,shift_code,machine_code,category,duration_minutes,reason_code\n"
            "2026-12-14,SHIFT-A,VMC-05,breakdown,30,\n"
            "2026-12-14,SHIFT-A,VMC-05,breakdown,20,\n"  # duplicate blank reason!
            "2026-12-14,SHIFT-A,VMC-05,blockage,460,MAT-WAIT\n"  # exceeds 480 min total
        )
        headers, raw_rows = parse_csv_rows(csv_text.encode("utf-8"))
        parsed, issues = validate_downtime_rows(
            headers=headers,
            raw_rows=raw_rows,
            valid_shifts=self.shifts,
            valid_machines=self.machines,
        )
        self.assertEqual(len(parsed), 1)
        codes = {i.code for i in issues}
        self.assertIn("DUPLICATE_DOWNTIME_ENTRY", codes)
        self.assertIn("DOWNTIME_EXCEEDS_SHIFT", codes)


if __name__ == "__main__":
    unittest.main()
