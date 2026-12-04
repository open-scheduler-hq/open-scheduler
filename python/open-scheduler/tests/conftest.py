"""Shared fixtures. `db` runs each test on SQLite and, when OS_TEST_POSTGRES_URL is set, on PostgreSQL too. Every test
database is migrated with the test plugin `notes` (M4 spec §6), whose tables point at the core's."""

import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Engine, create_engine, inspect, text
from sqlalchemy.engine import make_url

from open_scheduler.storage import Database, migrate

from .plugins.notes import NOTES

POSTGRES_URL = os.environ.get("OS_TEST_POSTGRES_URL")


def migrate_for_tests(engine: Engine) -> None:
    """The core's tables and the test plugin's, without installed plugins."""
    migrate(engine, plugins=[NOTES], load_entry_points=False)


@pytest.fixture(scope="session")
def sqlite_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A migrated SQLite file, copied for every test (faster than migrating each time)."""
    path = tmp_path_factory.mktemp("template") / "os.db"
    engine = create_engine(f"sqlite:///{path}")
    migrate_for_tests(engine)
    engine.dispose()
    return path


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """A fresh, migrated schema for this test session; dropped at the end."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_test_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    engine = create_engine(url)
    migrate_for_tests(engine)
    engine.dispose()
    yield url.render_as_string(hide_password=False)
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def db(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Database]:
    if request.param == "sqlite":
        template: Path = request.getfixturevalue("sqlite_template")
        path = tmp_path / "os.db"
        shutil.copy(template, path)
        database = Database(f"sqlite:///{path}")
        yield database
        database.engine.dispose()
        return
    url: str = request.getfixturevalue("postgres_url")
    database = Database(url)
    yield database
    with database.engine.begin() as connection:  # every table there is, the plugins' too, but not the histories
        names = [name for name in inspect(connection).get_table_names() if not name.endswith("alembic_version")]
        quoted = ", ".join(f'"{name}"' for name in names)
        connection.execute(text(f"TRUNCATE {quoted} CASCADE"))
    database.engine.dispose()
