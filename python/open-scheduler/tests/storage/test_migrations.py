"""Migrations: our own history and table prefix, living next to a host's tables (spec §4.2)."""

from pathlib import Path

import pytest
from sqlalchemy import Column, Integer, MetaData, String, Table, UniqueConstraint, create_engine, inspect, text
from sqlalchemy.engine import Engine

from open_scheduler.storage import migrate
from open_scheduler.storage.base import Base
from open_scheduler.storage.migrate import VERSION_TABLE, schema_diff

host_metadata = MetaData()
host_users = Table("users", host_metadata, Column("id", Integer, primary_key=True), Column("email", String(200)))
host_versions = Table("alembic_version", host_metadata, Column("version_num", String(32), primary_key=True))


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty_engine(request: pytest.FixtureRequest, tmp_path: Path) -> Engine:
    if request.param == "sqlite":
        return create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    url: str = request.getfixturevalue("postgres_url")
    engine = create_engine(url)
    with engine.begin() as connection:  # the session schema is already migrated; start from nothing
        for table in reversed(Base.metadata.sorted_tables):
            connection.execute(text(f"DROP TABLE IF EXISTS {table.name} CASCADE"))
        connection.execute(text(f"DROP TABLE IF EXISTS {VERSION_TABLE}"))
    request.addfinalizer(lambda: _restore(engine))
    return engine


def _restore(engine: Engine) -> None:
    host_metadata.drop_all(engine)
    migrate(engine)
    engine.dispose()


def test_migrate_creates_exactly_the_models(empty_engine: Engine) -> None:
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []
    tables = set(inspect(empty_engine).get_table_names())
    assert {t.name for t in Base.metadata.sorted_tables} | {VERSION_TABLE} <= tables
    assert all(name.startswith("os_") for name in tables)


def test_migrate_is_idempotent(empty_engine: Engine) -> None:
    migrate(empty_engine)
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []


def test_host_tables_and_host_alembic_history_are_left_alone(empty_engine: Engine) -> None:
    host_metadata.create_all(empty_engine)
    with empty_engine.begin() as connection:
        connection.execute(host_users.insert().values(id=1, email="host@example.org"))
        connection.execute(host_versions.insert().values(version_num="host_head"))
    migrate(empty_engine)
    assert schema_diff(empty_engine) == []  # host tables are not reported as "extra"
    with empty_engine.connect() as connection:
        assert connection.execute(text("SELECT email FROM users")).scalar_one() == "host@example.org"
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "host_head"
        assert connection.execute(text(f"SELECT version_num FROM {VERSION_TABLE}")).scalar_one() == "0001"


def test_every_table_has_the_tenant_keys() -> None:
    for table in Base.metadata.sorted_tables:
        assert table.name.startswith("os_")
        assert "tenant_id" in table.c
        uniques = [{c.name for c in con.columns} for con in table.constraints if isinstance(con, UniqueConstraint)]
        assert {"tenant_id", "id"} in uniques, table.name
        for fk in table.foreign_key_constraints:
            assert fk.column_keys[0] == "tenant_id", (table.name, fk.column_keys)
            assert fk.elements[0].column.name == "tenant_id"
