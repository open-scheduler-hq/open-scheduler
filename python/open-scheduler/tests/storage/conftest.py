"""Storage fixtures: an empty database, on SQLite and (with OS_TEST_POSTGRES_URL) PostgreSQL."""

from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import Engine

from ..conftest import migrate_for_tests


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty_engine(request: pytest.FixtureRequest, tmp_path: Path) -> Engine:
    """A database without any tables. On PostgreSQL it's the session's schema, migrated and empty again afterwards."""
    if request.param == "sqlite":
        return create_engine(f"sqlite:///{tmp_path / 'host.db'}")
    url: str = request.getfixturevalue("postgres_url")
    engine = create_engine(url)
    _drop_every_table(engine)
    request.addfinalizer(lambda: _restore(engine))
    return engine


def _drop_every_table(engine: Engine) -> None:
    with engine.begin() as connection:
        for name in inspect(connection).get_table_names():
            connection.execute(text(f'DROP TABLE IF EXISTS "{name}" CASCADE'))


def _restore(engine: Engine) -> None:
    _drop_every_table(engine)
    migrate_for_tests(engine)
    engine.dispose()
