"""Migration 0013 (M7 spec §3.4): the index `ix_os_booking_created_by` on `(tenant_id, created_by)`, which lists of
the caller's own bookings across workspaces read by. Downgrading drops it and keeps the rest."""

import pytest
from sqlalchemy import inspect
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.migrate import schema_diff

from .migration_helpers import to_revision

INDEX = "ix_os_booking_created_by"


@pytest.fixture
def m7_engine(empty_engine: Engine) -> Engine:
    to_revision(empty_engine, "0012")
    return empty_engine


def indexes(engine: Engine) -> dict[str, list[str | None]]:
    return {str(i["name"]): list(i["column_names"]) for i in inspect(engine).get_indexes("os_booking")}


def test_upgrade_adds_the_index(m7_engine: Engine) -> None:
    assert INDEX not in indexes(m7_engine)
    migrate(m7_engine)
    assert schema_diff(m7_engine) == []
    assert indexes(m7_engine)[INDEX] == ["tenant_id", "created_by"]


def test_downgrade_drops_it(m7_engine: Engine) -> None:
    migrate(m7_engine)
    to_revision(m7_engine, "0012", down=True)
    found = indexes(m7_engine)
    assert INDEX not in found and "ix_os_booking_booked_for" in found
