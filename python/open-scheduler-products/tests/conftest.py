"""Shared fixtures of the packs' tests: `db` runs each test on SQLite and, when
OS_TEST_POSTGRES_URL is set, on PostgreSQL too, as the library's tests do."""

import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
import time_machine
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from open_scheduler.storage import Database, migrate
from open_scheduler_products import plugin

from .helpers import NOW

POSTGRES_URL = os.environ.get("OS_TEST_POSTGRES_URL")


@pytest.fixture(autouse=True)
def _the_helpers_day() -> Iterator[None]:
    """Every clock of the process runs from the helpers' `NOW`, as the scheduler's stands there: rows are stamped by
    the process's, and a row from after the leave year a test is about would change what it carries over. A test that
    moves the clocks itself travels from here; `time.monotonic` stays real."""
    with time_machine.travel(NOW, tick=True):
        yield


@pytest.fixture(scope="session")
def sqlite_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A migrated SQLite file, copied for every test."""
    path = tmp_path_factory.mktemp("template") / "os.db"
    engine = create_engine(f"sqlite:///{path}")
    migrate(engine, plugins=[plugin], load_entry_points=False)
    engine.dispose()
    return path


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """A fresh, migrated schema for this test session; dropped at the end."""
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_packs_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    engine = create_engine(url)
    migrate(engine, plugins=[plugin], load_entry_points=False)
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
    with database.engine.begin() as connection:
        names = [name for name in inspect(connection).get_table_names() if not name.endswith("alembic_version")]
        quoted = ", ".join(f'"{name}"' for name in names)
        connection.execute(text(f"TRUNCATE {quoted} CASCADE"))
    database.engine.dispose()
