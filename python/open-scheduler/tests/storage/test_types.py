"""UTCDateTime and DecimalType round trips on every database (spec §2.1)."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import Column, Integer, MetaData, Table, insert, select
from sqlalchemy.exc import StatementError

from open_scheduler.storage import Database
from open_scheduler.storage.types import DecimalType, UTCDateTime

metadata = MetaData()
values = Table(
    "os_test_values",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("at", UTCDateTime()),
    Column("amount", DecimalType()),
)


@pytest.fixture
def table(db: Database) -> Iterator[Database]:
    metadata.create_all(db.engine)
    yield db
    metadata.drop_all(db.engine)


def roundtrip(db: Database, **row: object) -> tuple[datetime | None, Decimal | None]:
    with db.engine.begin() as connection:
        connection.execute(insert(values).values(id=1, **row))
    with db.engine.connect() as connection:
        result = connection.execute(select(values.c.at, values.c.amount)).one()
    return result.at, result.amount


def test_datetime_is_stored_in_utc_with_microseconds(table: Database) -> None:
    berlin = timezone(timedelta(hours=1))
    at, _ = roundtrip(table, at=datetime(2026, 12, 14, 9, 30, 15, 123456, tzinfo=berlin))
    assert at == datetime(2026, 12, 14, 8, 30, 15, 123456, tzinfo=UTC)
    assert at is not None and at.tzinfo is UTC


def test_naive_datetime_is_rejected(table: Database) -> None:
    with pytest.raises(StatementError, match="timezone"):
        roundtrip(table, at=datetime(2026, 12, 14, 9, 30))


def test_datetime_comparison_uses_utc(table: Database) -> None:
    roundtrip(table, at=datetime(2026, 12, 14, 8, 0, tzinfo=UTC))
    plus_two = timezone(timedelta(hours=2))
    with table.engine.connect() as connection:
        later = select(values.c.id).where(values.c.at > datetime(2026, 12, 14, 9, 59, tzinfo=plus_two))
        assert connection.execute(later).all() == [(1,)]


@pytest.mark.parametrize("amount", ["0.1", "0.0001", "99999999.9999", "12", "-3.5"])
def test_decimal_values_survive_storage(table: Database, amount: str) -> None:
    _, stored = roundtrip(table, amount=Decimal(amount))
    assert stored == Decimal(amount)
    assert isinstance(stored, Decimal)


def test_stored_decimals_add_up_exactly(table: Database) -> None:
    with table.engine.begin() as connection:
        connection.execute(insert(values), [{"id": i, "amount": Decimal("0.1")} for i in range(3)])
    with table.engine.connect() as connection:
        amounts = connection.execute(select(values.c.amount)).scalars().all()
    assert sum(amounts, Decimal(0)) == Decimal("0.3")


@pytest.mark.parametrize("amount", [Decimal("0.00001"), Decimal("100000000"), Decimal("NaN"), 0.1, True])
def test_invalid_decimals_are_rejected(table: Database, amount: object) -> None:
    with pytest.raises(StatementError):
        roundtrip(table, amount=amount)


def test_null_values(table: Database) -> None:
    assert roundtrip(table, at=None, amount=None) == (None, None)
