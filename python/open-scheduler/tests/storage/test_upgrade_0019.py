"""Migration 0019 (M9 spec §2.5; part A plan decision 4): `os_secret_key`, its one row seeded without a fingerprint,
so the first start fills it; a downgrade drops the table."""

import pytest
from sqlalchemy import event, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.storage.db import _enable_sqlite_foreign_keys
from open_scheduler.storage.migrate import schema_diff

from .migration_helpers import to_revision


@pytest.fixture
def m8_engine(empty_engine: Engine) -> Engine:
    if empty_engine.dialect.name == "sqlite":
        event.listen(empty_engine, "connect", _enable_sqlite_foreign_keys)
    to_revision(empty_engine, "0018")
    return empty_engine


def test_upgrade_adds_the_table_with_its_one_empty_row(m8_engine: Engine) -> None:
    to_revision(m8_engine, "0019")
    assert "os_secret_key" not in str(schema_diff(m8_engine))  # as the models have it
    with m8_engine.connect() as connection:
        rows = connection.execute(text("SELECT id, fingerprint, set_at FROM os_secret_key")).all()
    assert [tuple(row) for row in rows] == [(1, None, None)]


def test_downgrade_drops_it(m8_engine: Engine) -> None:
    to_revision(m8_engine, "0019")
    to_revision(m8_engine, "0018", down=True)
    assert "os_secret_key" not in inspect(m8_engine).get_table_names()
