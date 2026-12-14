"""SQLite plans without statistics: it must find a booking's resources by the booking, not read the whole tenant's."""

from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import event, select

from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingSeries, BookingSeriesResource

from .test_tenant_filter import seed


@pytest.mark.parametrize(("parent", "key"), [(Booking, "booking_id"), (BookingSeries, "series_id")])
def test_a_bookings_resources_are_found_by_the_booking(
    db: Database, parent: type[Booking] | type[BookingSeries], key: str
) -> None:
    """Sorted by id, they tempted SQLite into the index on (tenant, id): one booking read every resource of every
    booking of the tenant."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite's planner")
    ids = seed(db, "acme")
    with db.session("acme") as s:
        series = BookingSeries(
            workspace_id=ids["workspace"],
            booking_type_id=ids["booking_type"],
            start_at=datetime(2026, 12, 14, 9, tzinfo=UTC),
            end_at=datetime(2026, 12, 14, 10, tzinfo=UTC),
            time_zone="UTC",
            rule="FREQ=WEEKLY;COUNT=2",
            allocations=[BookingSeriesResource(resource_id=ids["resource"], amount=None)],
        )
        s.add(series)
        s.commit()
    table = parent.allocations.property.mapper.local_table.name
    asked: list[tuple[str, Any]] = []

    def keep(*args: Any) -> None:  # (connection, cursor, statement, parameters, ...)
        asked.append((args[2], args[3]))

    event.listen(db.engine, "before_cursor_execute", keep)
    try:
        with db.session("acme") as s:
            found = s.scalars(select(parent)).all()
            assert found and all(row.allocations for row in found)
    finally:
        event.remove(db.engine, "before_cursor_execute", keep)
    [(statement, parameters)] = [(s, p) for s, p in asked if f"FROM {table}" in s]
    for count in (1, 50):  # as many bookings as a page or a dialog asks for
        wider = statement.replace("IN (?)", f"IN ({', '.join('?' * count)})")
        given = (*[parameters[0]] * count, *parameters[1:])
        with db.engine.connect() as connection:
            plan = [row[3] for row in connection.exec_driver_sql(f"EXPLAIN QUERY PLAN {wider}", given)]
        assert f"{key}=?" in plan[0], plan
