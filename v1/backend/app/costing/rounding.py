"""Centralised, configurable Decimal rounding policy for CostForge.

Strictly forbids floating-point values for money or rate calculations.
"""

from __future__ import annotations

from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal, InvalidOperation
from enum import StrEnum

INTERNAL_DECIMAL_PLACES = 6
_PCT_DECIMAL_PLACES = 2

_INTERNAL_QUANTIZER = Decimal("1").scaleb(-INTERNAL_DECIMAL_PLACES)
_PCT_QUANTIZER = Decimal("1").scaleb(-_PCT_DECIMAL_PLACES)

ZERO = Decimal("0")
SIXTY = Decimal("60")
HUNDRED = Decimal("100")
SECONDS_PER_HOUR = Decimal("3600")


class RoundingMode(StrEnum):
    HALF_UP = "ROUND_HALF_UP"
    HALF_EVEN = "ROUND_HALF_EVEN"


_DECIMAL_ROUNDING_MAP: dict[RoundingMode, str] = {
    RoundingMode.HALF_UP: ROUND_HALF_UP,
    RoundingMode.HALF_EVEN: ROUND_HALF_EVEN,
}


def require_decimal(value: Decimal | int | str, field_name: str = "value") -> Decimal:
    """Convert an int/str/Decimal to Decimal, strictly rejecting float and bool."""
    if isinstance(value, bool):
        raise TypeError(f"{field_name} must be Decimal/int/str, not bool")
    if isinstance(value, float):
        raise TypeError(f"{field_name} must NOT be float; use Decimal or string representation")
    if isinstance(value, Decimal):
        if value.is_nan() or value.is_infinite():
            raise ValueError(f"{field_name} must be finite, got {value!r}")
        return value
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, str):
        try:
            parsed = Decimal(value.strip())
        except InvalidOperation as exc:
            raise ValueError(f"Invalid decimal string for {field_name}: {value!r}") from exc
        if parsed.is_nan() or parsed.is_infinite():
            raise ValueError(f"{field_name} must be finite, got {value!r}")
        return parsed
    raise TypeError(f"{field_name} has unsupported type {type(value).__name__}")


def _quantizer(decimal_places: int) -> Decimal:
    if decimal_places < 0 or decimal_places > INTERNAL_DECIMAL_PLACES:
        raise ValueError(
            f"decimal_places must be between 0 and {INTERNAL_DECIMAL_PLACES}, got {decimal_places}"
        )
    return Decimal("1").scaleb(-decimal_places)


def quantize_internal(value: Decimal) -> Decimal:
    """Round intermediate persisted value to NUMERIC(18,6) precision."""
    checked = require_decimal(value)
    return checked.quantize(_INTERNAL_QUANTIZER, rounding=ROUND_HALF_UP)


def quantize_currency(
    value: Decimal,
    *,
    decimal_places: int = 2,
    rounding_mode: RoundingMode = RoundingMode.HALF_UP,
) -> Decimal:
    """Round a monetary total for display/reporting once from unrounded sums."""
    checked = require_decimal(value)
    return checked.quantize(_quantizer(decimal_places), rounding=_DECIMAL_ROUNDING_MAP[rounding_mode])


def quantize_unit_cost(
    value: Decimal,
    *,
    decimal_places: int = 2,
    rounding_mode: RoundingMode = RoundingMode.HALF_UP,
) -> Decimal:
    """Round a per-piece unit cost for display/reporting."""
    checked = require_decimal(value)
    return checked.quantize(_quantizer(decimal_places), rounding=_DECIMAL_ROUNDING_MAP[rounding_mode])


def quantize_pct(
    value: Decimal,
    *,
    rounding_mode: RoundingMode = RoundingMode.HALF_UP,
) -> Decimal:
    """Round a percentage value to 2 decimal places."""
    checked = require_decimal(value)
    return checked.quantize(_PCT_QUANTIZER, rounding=_DECIMAL_ROUNDING_MAP[rounding_mode])
