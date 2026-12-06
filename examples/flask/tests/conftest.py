"""A fresh SQLite file per test, with Open Scheduler's tables, the example's `users` table, Alice (an admin) and Bob."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient
from open_scheduler.api import scheduler_of
from open_scheduler.storage import migrate
from sqlalchemy import create_engine

from scheduler_app import create_app
from scheduler_app.users import add_user, create_tables

SECRET_KEY = "a-secret-key-only-for-the-tests"


@pytest.fixture
def database_url(tmp_path: Path) -> str:
    url = f"sqlite:///{tmp_path / 'example.db'}"
    engine = create_engine(url)
    migrate(engine)
    create_tables(engine)
    add_user(engine, "alice", "Alice Admin", "alice-password", admin=True)
    add_user(engine, "bob", "Bob Member", "bob-password")
    engine.dispose()
    return url


@pytest.fixture
def elements_dir(tmp_path: Path) -> Path:
    """The elements' bundle, as `just build` makes it; CI's job for the examples builds no JS."""
    folder = tmp_path / "elements"
    folder.mkdir()
    (folder / "os-elements.js").write_text("// the elements' bundle\n")
    return folder


@pytest.fixture
def app(database_url: str, elements_dir: Path) -> Iterator[Flask]:
    app = create_app(database_url, secret_key=SECRET_KEY, elements_dir=elements_dir, run_jobs=False, debug=False)
    yield app
    scheduler_of(app.extensions["open_scheduler"]).db.engine.dispose()
    app.extensions["example_users"].dispose()


@pytest.fixture
def client(app: Flask) -> FlaskClient:
    return app.test_client()
