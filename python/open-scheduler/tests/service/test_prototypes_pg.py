"""Prototypes and booking writes racing on PostgreSQL (M10 spec §3.6): a booking can't land on a type while it
becomes its kind's prototype, and changing a type doesn't deadlock with a series write of that type.

On SQLite one write transaction runs at a time, and the paused writes below would wait for each other, so these run
on PostgreSQL only."""

import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from starlette.requests import Request

import open_scheduler.service.bookings as bookings_module
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingTypeIn,
    BookingTypePatch,
    NodeIn,
    ResourceIn,
    ResourceOut,
    ResourceTypeIn,
    SeriesIn,
    SeriesPatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .build import problems, workspace

START = datetime(2030, 1, 7, 9, tzinfo=UTC)
SETUP = User(id="setup")


@pytest.fixture(autouse=True)
def _postgres_only(db: Database) -> None:
    if db.engine.dialect.name != "postgresql":
        pytest.skip("the race needs PostgreSQL's row locks")


class Gated:
    """Allows everything; a check of `gated` waits at its authorize until released, so the test can hold a write
    there."""

    def __init__(self, gated: tuple[str, str] | None = None) -> None:
        self.gated = gated
        self.reached, self.release = threading.Event(), threading.Event()

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        if (check.user.id, check.action) == self.gated:
            self.reached.set()
            self.release.wait(20)
        return True


def in_thread(name: str, work: Callable[[], Any], box: dict[str, Any]) -> threading.Thread:
    def run() -> None:
        try:
            box[name] = work()
        except Exception as error:
            box[name] = error

    thread = threading.Thread(target=run, name=name)
    thread.start()
    return thread


def a_room(scheduler: Scheduler) -> tuple[WorkspaceOut, ResourceOut]:
    with scheduler.session("acme", SETUP) as s:
        ws = workspace(s, "Studio")
        kind = s.resource_types.create(ResourceTypeIn(name="Room"))
        room = s.resources.create(ResourceIn(resource_type_id=kind.id, name="Room 1"))
        s.nodes.create(ws.id, NodeIn(resource_id=room.id))
    return ws, room


def test_a_booking_written_meanwhile_keeps_its_type_from_becoming_a_prototype(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    scheduler = Scheduler(db, Gated(), load_entry_points=False)
    ws, room = a_room(scheduler)
    with scheduler.session("acme", SETUP) as s:
        plain = s.booking_types.create(BookingTypeIn(workspace_id=ws.id, name="Plain", kind="course"))
    reached, release = threading.Event(), threading.Event()
    real = bookings_module.steps.business_issues

    def slow(*args: Any, **kwargs: Any) -> Any:  # a slow rule or plugin check, after the type was read
        if threading.current_thread().name == "booking":
            reached.set()
            release.wait(20)
        return real(*args, **kwargs)

    monkeypatch.setattr(bookings_module.steps, "business_issues", slow)
    box: dict[str, Any] = {}

    def book() -> Any:
        with scheduler.session("acme", User(id="ann")) as s:
            body = BookingIn(
                booking_type_id=plain.id,
                start=START,
                end=START + timedelta(hours=1),
                resources=[AllocationIn(resource_id=room.id)],
            )
            return s.bookings.create(body)

    def make_prototype() -> Any:
        with scheduler.session("acme", SETUP) as s:
            return s.booking_types.update(plain.id, BookingTypePatch(prototype=True))

    booking = in_thread("booking", book, box)
    assert reached.wait(20)
    making = in_thread("prototype", make_prototype, box)
    making.join(2)
    assert making.is_alive()  # it waits for the booking's write
    release.set()
    booking.join(30)
    making.join(30)
    assert not isinstance(box["booking"], Exception), box
    refused = box["prototype"]
    assert isinstance(refused, ValidationFailed), box
    assert [p[2].get("reason") for p in problems(refused)] == ["prototype_in_use"]


def test_changing_a_type_and_a_series_of_it_at_once_both_finish(db: Database) -> None:
    host = Gated(("admin", "booking_type.write"))
    scheduler = Scheduler(db, host, load_entry_points=False)
    ws, room = a_room(scheduler)

    def stages(key: str) -> list[dict[str, Any]]:
        return [{"key": key, "label": key, "approvers": {"permission": "booking.approve"}}]

    with scheduler.session("acme", SETUP) as s:
        body = {"workspace_id": ws.id, "name": "Lesson", "approval": "required", "approval_stages": stages("a")}
        lesson = s.booking_types.create(BookingTypeIn.model_validate(body))
        series = s.series.create(
            SeriesIn(
                booking_type_id=lesson.id,
                start=START,
                end=START + timedelta(hours=1),
                resources=[AllocationIn(resource_id=room.id)],
                rule="FREQ=DAILY;COUNT=2",
            )
        )
    box: dict[str, Any] = {}

    def restage() -> Any:
        with scheduler.session("acme", User(id="admin")) as s:
            return s.booking_types.update(lesson.id, BookingTypePatch.model_validate({"approval_stages": stages("b")}))

    def lengthen() -> Any:
        with scheduler.session("acme", User(id="ann")) as s:
            return s.series.update(series.id, SeriesPatch(rule="FREQ=DAILY;COUNT=4"))

    changing = in_thread("type", restage, box)
    assert host.reached.wait(20)  # the type's write is at its authorize
    lengthening = in_thread("series", lengthen, box)
    time.sleep(2)  # the series write is under way
    host.release.set()
    changing.join(40)
    lengthening.join(40)
    assert not [result for result in box.values() if isinstance(result, Exception)], box
