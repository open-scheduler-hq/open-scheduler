"""Migration 0024: a workspace's `product` (M10 spec §2.2), unique per tenant when set. Existing workspaces have none;
a downgrade drops it and keeps the rows."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import Column, String, inspect
from sqlalchemy.engine import Engine

from open_scheduler.storage import Database
from open_scheduler.storage.migrate import schema_diff
from open_scheduler.storage.models import Workspace

from .migration_helpers import old_table, to_revision

NOW = datetime(2026, 12, 1, tzinfo=UTC)
STAMPS: dict[str, Any] = {"metadata": {}, "created_at": NOW, "updated_at": NOW}
WORKSPACES = old_table("os_workspace", Column("name", String(200)))


@pytest.fixture
def old_engine(empty_engine: Engine) -> Engine:
    """Two workspaces in each of two tenants, as 0023 has them."""
    to_revision(empty_engine, "0023")
    with empty_engine.begin() as connection:
        rows = [{"id": uuid.uuid4(), "tenant_id": t, "name": n, **STAMPS} for t in ("acme", "globex") for n in "AB"]
        connection.execute(WORKSPACES.insert(), rows)
    return empty_engine


def test_existing_workspaces_have_no_product(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
    with Database(old_engine).session("acme") as s:
        assert [w.product for w in s.query(Workspace).all()] == [None, None]


def test_a_downgrade_drops_it_and_keeps_the_rows(old_engine: Engine) -> None:
    to_revision(old_engine, "head")
    to_revision(old_engine, "0023", down=True)
    assert "product" not in {c["name"] for c in inspect(old_engine).get_columns("os_workspace")}
    with old_engine.connect() as connection:
        assert len(connection.execute(WORKSPACES.select()).all()) == 4
    to_revision(old_engine, "head")
    assert schema_diff(old_engine) == []
