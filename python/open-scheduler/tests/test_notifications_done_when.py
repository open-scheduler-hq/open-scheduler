"""M7 part A, done when (M7 spec §1.4), end to end: a FastAPI host mounting the library, with a `UserDirectory`.

1. Bob's request in workspace W makes a `booking.requested` notice for Alice and none for Bob; Alice's approval makes
   `booking.approved` for Bob; both reach a test channel and the inbox. Approving a weekly series makes one
   `series.approved` notice, not one per week.
2. A notice about a booking whose details the recipient may not see carries the private block only, through every
   channel. A scheduler without `get_user` delivers nothing and leaves the jobs queued.
"""

from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import User
from open_scheduler.plugins import Delivery, NotificationChannel, hookimpl
from open_scheduler.schemas import BookingTypePatch
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job

from .service import notice_build as nb
from .service.build import at
from .service.notice_build import Office, Pings, as_user

NOW = datetime(2026, 12, 7, tzinfo=UTC)


class Directory(nb.DirectoryHost):
    """The host's hooks: `decide()`, the caller from `X-User`, and a directory."""

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None


@dataclass
class Tap:
    """A test channel plugin: `tap.log` keeps what it gets."""

    got: list[Delivery] = field(default_factory=lambda: [])

    OPEN_SCHEDULER_NAME = "tap"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def notification_channels(self) -> list[NotificationChannel]:
        return [NotificationChannel("tap.log", self.got.append)]


@dataclass
class Host:
    app: FastAPI
    scheduler: Scheduler
    tap: Tap
    office: Office

    def client(self, user: str) -> TestClient:
        return TestClient(self.app, headers={"X-User": user}, base_url="http://host.example.com/scheduler/")

    def run(self) -> None:
        self.scheduler.run_due_jobs()

    def tapped(self, user: str) -> list[str]:
        return [d.kind for d in self.tap.got if d.recipient.id == user]


@pytest.fixture
def host(db: Database) -> Iterator[Host]:
    office = nb.make_office(db)
    tap = Tap()
    library = create_app(
        db, Directory(), plugins=[tap, Pings(("eve",))], load_entry_points=False, run_jobs=False, clock=lambda: NOW
    )
    app = FastAPI()
    app.mount("/scheduler", library)
    yield Host(app, scheduler_of(library), tap, office)


def inbox(c: TestClient) -> list[dict[str, Any]]:
    response = c.get("v1/notices")
    assert response.status_code == 200, response.text
    return response.json()["items"]


def kinds(c: TestClient) -> list[str]:
    return [item["kind"] for item in inbox(c)]


def posted(c: TestClient, path: str, body: dict[str, Any], status: int = 201) -> dict[str, Any]:
    response = c.post(path, json=body)
    assert response.status_code == status, response.text
    return response.json()


def leave(host: Host, **extra: Any) -> dict[str, Any]:
    o = host.office
    return {
        "booking_type_id": str(o.leave.id),
        "start": at(9).isoformat(),
        "end": at(10).isoformat(),
        "resources": [{"resource_id": str(o.bob.id)}],
        "booked_for": "bob",
        **extra,
    }


def test_a_request_and_its_approval_reach_the_channel_and_the_inbox(host: Host) -> None:
    with host.client("bob") as bob, host.client("alice") as alice:
        made = posted(bob, "v1/bookings", leave(host))
        host.run()
        assert "booking.requested" in kinds(alice) and kinds(bob) == []
        assert host.tapped("alice") == ["booking.requested"] and host.tapped("bob") == []
        posted(alice, f"v1/bookings/{made['id']}/approve", {"comment": "enjoy"}, status=200)
        host.run()
        assert kinds(bob) == ["booking.approved"]
        assert host.tapped("bob") == ["booking.approved"]
        (approved,) = inbox(bob)
        assert (approved["comment"], approved["title"]) == ("enjoy", "Your booking was approved")


def test_approving_a_weekly_series_makes_one_notice(host: Host) -> None:
    with host.client("bob") as bob, host.client("alice") as alice:
        made = posted(bob, "v1/series", leave(host, rule="FREQ=WEEKLY;COUNT=6"))
        host.run()
        assert kinds(alice).count("series.requested") == 1 and "booking.requested" not in kinds(alice)
        posted(alice, f"v1/series/{made['id']}/approve", {}, status=200)
        host.run()
        assert kinds(bob) == ["series.approved"]
        assert host.tapped("bob") == ["series.approved"]


def test_a_recipient_who_may_not_see_the_details_gets_the_private_block_everywhere(host: Host) -> None:
    o = host.office
    with host.client("dana") as dana, host.client("eve") as eve:
        meeting = {
            "booking_type_id": str(o.meeting.id),
            "start": at(9).isoformat(),
            "end": at(10).isoformat(),
            "resources": [{"resource_id": str(o.rooms[0].id)}],
            "description": "Salary talks",
        }
        posted(dana, "v1/bookings", meeting)
        nb.make_notices(host.scheduler)  # Eve is told (the test kind tells her)...
        with as_user(host.scheduler, "alice") as alice:  # ...then the type becomes private before delivery
            alice.booking_types.update(o.meeting.id, BookingTypePatch(privacy="private", private_label="Busy"))
        host.run()
        (item,) = inbox(eve)
        assert item["level"] == "private" and item["subject"]["label"] == "Busy"
        assert "Salary" not in eve.get("v1/notices").text and "Meeting" not in eve.get("v1/notices").text
    (tapped,) = [d for d in host.tap.got if d.recipient.id == "eve"]
    assert tapped.level == "private" and tapped.subject is not None
    assert "Salary" not in repr(tapped) and "Meeting" not in repr(tapped.texts("en", "UTC"))


def test_a_scheduler_without_get_user_delivers_nothing(db: Database, host: Host) -> None:
    with host.client("bob") as bob:
        posted(bob, "v1/bookings", leave(host))
    bare = Scheduler(db, nb.NoGetUser(), plugins=[Tap()], load_entry_points=False, clock=lambda: NOW)
    bare.run_due_jobs()
    with db.system_session() as s:
        queued = [(j.kind, j.status, j.attempts) for j in s.scalars(select(Job).where(Job.kind.like("notices.%")))]
    assert queued == [("notices.make", "queued", 0)]
    host.run()  # a process with hooks then does it
    assert host.tapped("alice") == ["booking.requested"]
