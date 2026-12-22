"""Migration 0021: a resource type's capacity unit by language. The default and the packs' units get English and
German texts, any other text stays the one text everyone reads, and a downgrade keeps each unit's string."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal

import pytest
from sqlalchemy import Column, String, event, inspect, update
from sqlalchemy.engine import Engine

from open_scheduler.service.convert import resource_type_out
from open_scheduler.storage import Database
from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import ResourceType
from open_scheduler.storage.types import DecimalType, JSONType

from .migration_helpers import old_table, to_revision

RESOURCE_TYPES = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(20)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
)
UNIT_TEXTS = old_table(
    "os_resource_type",
    Column("name", String(200)),
    Column("capacity_unit", String(20)),
    Column("default_capacity", DecimalType),
    Column("field_defs", JSONType),
    Column("capacity_unit_texts", JSONType),
)
PIECES = {"en": {"one": "unit", "other": "units"}, "de": {"other": "Stück"}}
HOURS = {"en": {"other": "h/day"}, "de": {"other": "Std./Tag"}}
EXPECTED = {"units": PIECES, "Stück": PIECES, "h/day": HOURS, "Std./Tag": HOURS, "seats": {}, "%": {}, "Units": {}}
TENANTS = ("acme", "globex")


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """One resource type per unit, in two tenants, as 0020 has them."""
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0020")
    now = datetime(2026, 12, 1, tzinfo=UTC)
    with empty_engine.begin() as connection:
        connection.execute(
            RESOURCE_TYPES.insert(),
            [
                {"id": uuid.uuid4(), "tenant_id": tenant, "name": f"In {unit}", "capacity_unit": unit}
                | {"default_capacity": Decimal(1), "field_defs": [], "metadata": {}}
                | {"created_at": now, "updated_at": now}
                for tenant in TENANTS
                for unit in EXPECTED
            ],
        )
    return empty_engine


def stored(engine: Engine, tenant: str) -> dict[str, dict[str, dict[str, str]]]:
    with Database(engine).session(tenant) as s:
        return {kind.capacity_unit: kind.capacity_unit_texts for kind in s.query(ResourceType).all()}


def test_known_units_get_their_languages_and_others_stay_as_they_are(old_engine: Engine) -> None:
    to_revision(old_engine, "head")  # the models are the head's
    assert schema_diff(old_engine) == []
    for tenant in TENANTS:
        assert stored(old_engine, tenant) == EXPECTED
    with Database(old_engine).session("acme") as s:
        read = {out.capacity_unit: out for out in map(resource_type_out, s.query(ResourceType).all())}
        assert read["Stück"].capacity_unit_texts["en"].one == "unit"  # the string itself stays


def test_a_downgrade_keeps_each_unit_and_upgrade_again(old_engine: Engine) -> None:
    to_revision(old_engine, "0021")
    with old_engine.begin() as connection:  # as 0021 has it, not through the head's model (later columns)
        texts = {"en": {"other": "seats"}, "de": {"other": "Plätze"}}
        seats = (UNIT_TEXTS.c.tenant_id == "acme") & (UNIT_TEXTS.c.capacity_unit == "seats")
        connection.execute(update(UNIT_TEXTS).where(seats).values(capacity_unit_texts=texts))
    to_revision(old_engine, "0020", down=True)
    assert "capacity_unit_texts" not in {c["name"] for c in inspect(old_engine).get_columns("os_resource_type")}
    with old_engine.connect() as connection:
        units = sorted(row.capacity_unit for row in connection.execute(RESOURCE_TYPES.select()))
    assert units == sorted([*EXPECTED, *EXPECTED])
    to_revision(old_engine, "head")  # the models are the head's
    assert schema_diff(old_engine) == []
    assert stored(old_engine, "acme") == EXPECTED
