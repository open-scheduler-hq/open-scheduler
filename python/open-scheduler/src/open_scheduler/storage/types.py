"""Column types that behave the same on SQLite and PostgreSQL (spec §2.1)."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import JSON, DateTime, Dialect, Numeric, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.types import TypeDecorator, TypeEngine

__all__ = ["MAX_DECIMAL", "DecimalType", "JSONType", "UTCDateTime", "check_decimal"]

MAX_DECIMAL = Decimal("100000000")  # exclusive
_QUANTUM = Decimal("0.0001")

JSONType = JSON().with_variant(JSONB(), "postgresql")


class UTCDateTime(TypeDecorator[datetime]):
    """Aware datetimes only. Stored in UTC (naive UTC text on SQLite), always returned as aware UTC."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("naive datetime: a timezone (offset) is required")
        value = value.astimezone(UTC)
        return value.replace(tzinfo=None) if dialect.name == "sqlite" else value

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def check_decimal(value: object) -> Decimal:
    """A finite Decimal (or int) with at most 4 decimal places and an absolute value below 100,000,000."""
    if isinstance(value, bool) or not isinstance(value, Decimal | int):
        raise TypeError(f"expected Decimal or int, got {type(value).__name__}")
    decimal = Decimal(value)
    if not decimal.is_finite():
        raise ValueError("decimal must be finite")
    if abs(decimal) >= MAX_DECIMAL:
        raise ValueError("decimal must be below 100,000,000")
    if decimal != decimal.quantize(_QUANTUM):
        raise ValueError("decimal has more than 4 decimal places")
    return decimal


class DecimalType(TypeDecorator[Decimal]):
    """Exact decimals: NUMERIC(12,4) on PostgreSQL, fixed-format text on SQLite. Never a float."""

    impl = String(32)
    cache_ok = True

    def load_dialect_impl(self, dialect: Dialect) -> TypeEngine[Any]:
        if dialect.name == "postgresql":
            return dialect.type_descriptor(Numeric(12, 4, asdecimal=True))
        return dialect.type_descriptor(String(32))

    def process_bind_param(self, value: Decimal | None, dialect: Dialect) -> Any:
        if value is None:
            return None
        decimal = check_decimal(value).quantize(_QUANTUM)
        return decimal if dialect.name == "postgresql" else format(decimal, "f")

    def process_result_value(self, value: Any, dialect: Dialect) -> Decimal | None:
        if value is None:
            return None
        return Decimal(value) if isinstance(value, str) else Decimal(value).quantize(_QUANTUM)
