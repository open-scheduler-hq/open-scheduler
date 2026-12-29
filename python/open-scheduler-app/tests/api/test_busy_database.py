"""While a long write holds SQLite's one write lock (a large import), everybody else goes on reading, at once: what a
request notes in passing (that the session or the token was used) waits for nothing. A write is refused with 503
`database.busy`, by the library's API and by the app's."""

import logging
import threading
import time
from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta

import pytest
from sqlalchemy import func, select

import open_scheduler.storage.db as storage
from open_scheduler.storage import Database
from open_scheduler_app.org_settings import OrganizationSettings
from open_scheduler_app.storage import ApiTokenRow, SessionRow, noting, reading, writing
from open_scheduler_app.tokens import create_token

from .conftest import World, problem

WAIT = 1.0
"""How long a writer waits for another here, in seconds: no read may take that long."""


@pytest.fixture(autouse=True)
def _hasty(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", int(WAIT * 1000))


@pytest.fixture(autouse=True)
def _sqlite_only(_hasty: None, database: Database) -> None:
    if database.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")


@contextmanager
def somebody_writes(world: World) -> Generator[None]:
    with writing(world.database):
        yield


def test_reads_go_on_and_writes_are_refused(world: World) -> None:
    ada = world.user("ada@x.example", "Ada")
    acme = world.organization("Acme", ada)
    session = world.sign_in(ada, acme)
    world.clock.advance(timedelta(minutes=5))  # long enough for the next request to note that the session was used

    def seen_at() -> object:
        with reading(world.database) as s:
            return s.scalar(select(SessionRow.last_seen_at))

    before = seen_at()
    with somebody_writes(world):
        started = time.monotonic()
        for path in ("/api/v1/workspaces", "/api/app/v1/me"):
            answer = world.call("GET", path, session=session, organization=acme)
            assert answer.status_code == 200, answer.text
        assert time.monotonic() - started < WAIT
        assert seen_at() == before
        refused = [
            world.call("POST", "/api/v1/workspaces", {"name": "Lab"}, session=session, organization=acme),
            world.call("PATCH", "/api/app/v1/me", {"display_name": "Ada L."}, session=session),
        ]
    for answer in refused:
        problem(answer, 503, "database.busy")
        assert answer.headers["Retry-After"] == "60"
    renamed = world.call("PATCH", "/api/app/v1/me", {"display_name": "Ada L."}, session=session)
    assert renamed.status_code == 200, renamed.text
    assert seen_at() == world.clock.now()  # noted by the next request


def test_a_tokens_reads_go_on_too(world: World, caplog: pytest.LogCaptureFixture) -> None:
    ada = world.user("ada@x.example", "Ada")
    acme = world.organization("Acme", ada)
    with writing(world.database) as s:
        made = create_token(
            s,
            user_id=ada.id,
            organization_id=acme,
            name="Report",
            read_only=True,
            ends_at=None,
            settings=OrganizationSettings(),
            clock=world.clock,
        )
    world.secrets.secret(made.token)
    asked = {"Authorization": f"Bearer {made.token}"}
    with somebody_writes(world):
        started = time.monotonic()
        with caplog.at_level(logging.DEBUG, logger="open_scheduler_app"):
            assert world.call("GET", "/api/v1/workspaces", headers=asked).status_code == 200
        assert time.monotonic() - started < WAIT
    left_out = [r for r in caplog.records if "another write holds the database" in r.getMessage()]
    assert [(r.levelno, r.exc_info) for r in left_out] == [(logging.DEBUG, None)]
    with reading(world.database) as s:
        assert s.scalar(select(ApiTokenRow.last_used_at)) is None
    assert world.call("GET", "/api/v1/workspaces", headers=asked).status_code == 200
    with reading(world.database) as s:
        assert s.scalar(select(ApiTokenRow.last_used_at)) == world.clock.now()


def test_an_ordinary_write_beside_it_doesnt_cost_a_note(world: World) -> None:
    """A request's note (its session or token was used) waits a moment, so a write of some milliseconds doesn't leave
    it out."""

    def noted() -> bool:
        began = threading.Event()

        def write() -> None:
            with writing(world.database):
                began.set()
                time.sleep(0.01)

        writer = threading.Thread(target=write)
        writer.start()
        assert began.wait(5)
        rows = noting(world.database, lambda s: 1)
        writer.join()
        return rows == 1

    assert any(noted() for _ in range(10))  # not every time, should the machine be slow


def test_an_ended_session_is_nobodys_and_goes_later(world: World) -> None:
    ada = world.user("ada@x.example", "Ada")
    session = world.sign_in(ada, world.organization("Acme", ada))
    world.clock.advance(timedelta(days=400))

    def sessions() -> int | None:
        with reading(world.database) as s:
            return s.scalar(select(func.count()).select_from(SessionRow))

    with somebody_writes(world):
        started = time.monotonic()
        problem(world.call("GET", "/api/app/v1/me", session=session), 401, "auth.required")
        assert time.monotonic() - started < WAIT
        assert sessions() == 1
    problem(world.call("GET", "/api/app/v1/me", session=session), 401, "auth.required")
    assert sessions() == 0
