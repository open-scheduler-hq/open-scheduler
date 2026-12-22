"""Migration 0025: a resource type's `people` (M3 spec §2.3). Existing resource types, in every tenant, aren't people's,
and a row written without it (by a process from before) isn't either; a downgrade drops it and keeps the rows whole."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import Boolean, Column, String, inspect, select, update
from sqlalchemy.engine import Engine

from open_scheduler.storage import Database
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import ResourceType
from open_scheduler.storage.types import DecimalType, JSONType

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
STAMPS: dict[str, Any] = {"metadata": {}, "created_at": NOW, "updated_at": NOW}
RESOURCE_TYPES = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(40)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
)


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """A resource type in each of two tenants, as 0024 has them."""
    to_revision(empty_engine, "0024")
    with empty_engine.begin() as connection:
        rows = [
            {
                "id": uuid.uuid4(),
                "tenant_id": tenant,
                "name": "Person",
                "capacity_unit": "",
                "default_capacity": Decimal(1),
                "field_defs": [],
                **STAMPS,
            }
            for tenant in ("acme", "globex")
        ]
        connection.execute(RESOURCE_TYPES.insert(), rows)
    return empty_engine


PEOPLE_TYPES = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(40)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
    Column("people", Boolean),
)


def test_existing_resource_types_are_not_peoples(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    with Database(old_engine).session("acme") as s:
        assert [t.people for t in s.query(ResourceType).all()] == [False]
    with old_engine.connect() as connection:  # the other tenant's too
        found = connection.execute(select(PEOPLE_TYPES.c.tenant_id, PEOPLE_TYPES.c.people)).all()
    assert sorted((tenant, people) for tenant, people in found) == [("acme", False), ("globex", False)]


def test_a_row_written_without_it_isnt_peoples(old_engine: Engine) -> None:
    to_revision(old_engine, "0025")
    with old_engine.begin() as connection:  # as a process from before the column writes it
        connection.execute(
            RESOURCE_TYPES.insert(),
            [
                {
                    "id": uuid.uuid4(),
                    "tenant_id": "acme",
                    "name": "Room",
                    "capacity_unit": "",
                    "default_capacity": Decimal(1),
                    "field_defs": [],
                    **STAMPS,
                }
            ],
        )
        found = connection.execute(select(PEOPLE_TYPES.c.people).where(PEOPLE_TYPES.c.name == "Room")).scalar_one()
    assert found is False


def test_a_downgrade_drops_it_and_keeps_the_rows(old_engine: Engine) -> None:
    to_revision(old_engine, "0025")
    with old_engine.begin() as connection:  # one says its rows are people: the flag goes, the row stays whole
        connection.execute(update(PEOPLE_TYPES).where(PEOPLE_TYPES.c.tenant_id == "acme").values(people=True))
    with old_engine.connect() as connection:
        before = sorted(connection.execute(RESOURCE_TYPES.select()).all())
    to_revision(old_engine, "0024", down=True)
    assert "people" not in {c["name"] for c in inspect(old_engine).get_columns("os_resource_type")}
    with old_engine.connect() as connection:
        assert sorted(connection.execute(RESOURCE_TYPES.select()).all()) == before
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    with old_engine.connect() as connection:  # back up: nobody's, until the products' check says so again
        assert {row.people for row in connection.execute(select(PEOPLE_TYPES.c.people))} == {False}
