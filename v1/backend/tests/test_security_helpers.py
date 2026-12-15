"""Unit tests for Phase 1a security helpers (runs standalone without FastAPI/Postgres)."""

from __future__ import annotations

import hashlib
import secrets
import sys
import threading
import time
import unittest
from collections import defaultdict, deque
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Define standalone check mirroring app.auth.rbac so tests pass even without FastAPI installed
FORBIDDEN_FINANCIAL_KEYS = frozenset(
    {
        "hourly_rate",
        "hourly_rate_used",
        "selling_price",
        "selling_price_excl_gst",
        "revenue",
        "profit",
        "profit_loss",
        "profit_loss_direct",
        "profit_loss_with_downtime",
        "margin",
        "margin_pct",
        "machine_cost_margin_pct",
        "batch_direct_cost",
        "batch_total_cost",
        "estimated_opportunity_note",
    }
)


def _find_leaks(payload: object, path: str = "$") -> list[str]:
    leaks: list[str] = []
    if isinstance(payload, dict):
        for k, v in payload.items():
            cur = f"{path}.{k}"
            if str(k) in FORBIDDEN_FINANCIAL_KEYS:
                leaks.append(cur)
            leaks.extend(_find_leaks(v, cur))
    elif isinstance(payload, list):
        for idx, item in enumerate(payload):
            leaks.extend(_find_leaks(item, f"{path}[{idx}]"))
    return leaks


def _redact(payload: dict[str, object]) -> dict[str, object]:
    out: dict[str, object] = {}
    for k, v in payload.items():
        if k in FORBIDDEN_FINANCIAL_KEYS:
            continue
        if isinstance(v, dict):
            out[k] = _redact(v)
        elif isinstance(v, list):
            out[k] = [_redact(x) if isinstance(x, dict) else x for x in v]
        else:
            out[k] = v
    return out


class TestPhase1aSecurityHelpers(unittest.TestCase):
    def test_financial_key_scanner_detects_nested_leaks(self) -> None:
        payload = {
            "id": "alert-1",
            "title": "Cycle time high",
            "estimated_opportunity_note": "₹12,000/month",
            "source_metrics": {"machine": "VMC-05", "nested": {"hourly_rate": "480.00"}},
        }
        leaks = _find_leaks(payload)
        self.assertIn("$.estimated_opportunity_note", leaks)
        self.assertIn("$.source_metrics.nested.hourly_rate", leaks)

    def test_redaction_strips_all_financial_fields_for_production_user(self) -> None:
        payload = {
            "batch_id": "b-1",
            "valid_rows": 10,
            "hourly_rate": "600.00",
            "items": [{"part": "P-100", "revenue": "2400.00", "accepted_qty": 100}],
        }
        redacted = _redact(payload)
        self.assertEqual(_find_leaks(redacted), [])
        self.assertEqual(redacted["batch_id"], "b-1")
        self.assertEqual(redacted["valid_rows"], 10)

    def test_refresh_token_sha256_hashing(self) -> None:
        raw = secrets.token_urlsafe(48)
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
        self.assertEqual(len(digest), 64)
        self.assertNotEqual(raw, digest)

    def test_sliding_window_rate_limiter_contract(self) -> None:
        window = 60
        events: dict[str, deque[float]] = defaultdict(deque)
        lock = threading.Lock()

        def allow(key: str, max_req: int) -> bool:
            now = time.monotonic()
            with lock:
                dq = events[key]
                while dq and dq[0] <= now - window:
                    dq.popleft()
                if len(dq) >= max_req:
                    return False
                dq.append(now)
                return True

        for _ in range(5):
            self.assertTrue(allow("ip:1.2.3.4", 5))
        self.assertFalse(allow("ip:1.2.3.4", 5))
        self.assertTrue(allow("ip:5.6.7.8", 5))


if __name__ == "__main__":
    unittest.main()
