"""PostgreSQL ends one of two writes that wait for each other, or that can't be put one after the other: whoever sent
it hears 503 `database.conflict` with a short `Retry-After`, nothing of it is kept, and nobody sends it again for
them."""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from open_scheduler.storage import Database, write_conflict

from .build import booking_body, create, lab, problem


class Ended(Exception):
    """The driver's error, as far as we look at it."""

    def __init__(self, sqlstate: str) -> None:
        super().__init__(sqlstate)
        self.sqlstate = sqlstate


@pytest.mark.parametrize(
    ("sqlstate", "status", "code"),
    [("40P01", 503, "database.conflict"), ("40001", 503, "database.conflict"), ("23503", 500, "internal_error")],
)
def test_only_a_write_ended_for_another_ones_sake_can_be_sent_again(
    client: TestClient, caplog: pytest.LogCaptureFixture, sqlstate: str, status: int, code: str
) -> None:
    asked: list[None] = []
    error = OperationalError("UPDATE os_booking", {}, Ended(sqlstate))
    assert write_conflict(error) == write_conflict(Ended(sqlstate)) == (status == 503)

    @cast(FastAPI, client.app).post("/v1/ended")
    def ended() -> None:  # pyright: ignore[reportUnusedFunction]
        asked.append(None)
        raise error

    patient = TestClient(client.app, raise_server_exceptions=False)
    with caplog.at_level(logging.WARNING, logger="open_scheduler"):
        answer = patient.post("/v1/ended")
    body = problem(answer, status, code)
    assert "os_booking" not in answer.text and body["params"] == {}
    assert len(asked) == 1
    said = [(r.levelno, r.exc_info) for r in caplog.records if r.name.startswith("open_scheduler")]
    if status == 503:
        assert answer.headers["Retry-After"] == "1"
        assert said == [(logging.WARNING, None)] and f"SQLSTATE {sqlstate}" in caplog.text
    else:
        assert "Retry-After" not in answer.headers and said == []  # the server logs it, with its traceback


def test_a_booking_that_deadlocks_is_a_503_and_books_nothing(
    client: TestClient, db: Database, caplog: pytest.LogCaptureFixture
) -> None:
    """A booking of two devices takes them in the order of their ids; the other write has the second and wants the
    first. The booking has waited longer by then, so PostgreSQL ends it, a second after it began to wait."""
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    room = lab(client)
    other = create(client, "/resources", {"resource_type_id": room.resource_type, "name": "Laser"})["id"]
    create(client, f"/workspaces/{room.workspace}/nodes", {"resource_id": other})
    first, second = sorted([room.resource, other])
    both = [{"resource_id": first}, {"resource_id": second}]
    body = booking_body(room, "2026-12-14T09:00:00Z", "2026-12-14T10:00:00Z", resources=both)
    lock = text("SELECT id FROM os_resource WHERE id = CAST(:id AS uuid) FOR UPDATE")
    waiting = text("SELECT count(*) FROM pg_stat_activity WHERE CAST(:pid AS integer) = ANY(pg_blocking_pids(pid))")

    def waits_for(pid: int) -> bool:
        with db.engine.connect() as asking:  # a transaction would go on reading what it read first
            return bool(asking.scalar(waiting, {"pid": pid}))

    with ThreadPoolExecutor(1) as person, caplog.at_level(logging.WARNING, logger="open_scheduler"):
        with db.engine.begin() as connection:
            connection.execute(lock, {"id": second})
            booking = person.submit(client.post, "/v1/bookings", json=body)
            pid = connection.scalar(text("SELECT pg_backend_pid()"))
            until = time.monotonic() + 10
            while not waits_for(pid):
                assert time.monotonic() < until, "the booking never waited"
                time.sleep(0.01)
            connection.execute(lock, {"id": first})  # the circle is closed
        answer = booking.result()
    problem(answer, 503, "database.conflict")
    assert answer.headers["Retry-After"] == "1"
    assert [r.exc_info for r in caplog.records if r.name.startswith("open_scheduler")] == [None]
    with db.engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM os_booking")) == 0
    assert client.post("/v1/bookings", json=body).status_code == 201


def test_the_document_names_it(client: TestClient) -> None:
    operation = cast(FastAPI, client.app).openapi()["paths"]["/v1/bookings"]["post"]
    assert "`database.conflict`" in operation["responses"]["503"]["description"]
