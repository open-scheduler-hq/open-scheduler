"""Shared fixtures of the AI plugin's tests: `db` runs each test on SQLite and, when OS_TEST_POSTGRES_URL is set, on
PostgreSQL too, migrated with the core, the `ai` plugin and the `products` plugin, which its tests use."""

import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from open_scheduler.storage import Database, migrate
from open_scheduler_ai import AiPlugin
from open_scheduler_products import ProductsPlugin

POSTGRES_URL = os.environ.get("OS_TEST_POSTGRES_URL")


def migrate_for_tests(url: object) -> None:
    engine = create_engine(url)  # type: ignore[arg-type]
    migrate(engine, plugins=[AiPlugin(environ={}), ProductsPlugin()], load_entry_points=False)  # the tests use both
    engine.dispose()


@pytest.fixture(scope="session")
def sqlite_template(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("template") / "os.db"
    migrate_for_tests(f"sqlite:///{path}")
    return path


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_ai_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    url = make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"})
    migrate_for_tests(url)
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
