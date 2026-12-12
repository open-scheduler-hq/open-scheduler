"""The inbox API (M7 spec §2.6): `GET /v1/notices`, `GET /v1/notices/count` and `POST /v1/notices/read`, for the
caller only, each notice as they may see it now (§2.5)."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update
from starlette.requests import Request

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import User
from open_scheduler.schemas import BookingTypePatch, Principal, RoleAssignmentIn, RoleIn
from open_scheduler.service import Scheduler
from open_scheduler.service.context import encode_text_cursor
from open_scheduler.service.visibility import private_block_id
from open_scheduler.storage import Database
from open_scheduler.storage.models import NoticeRecipient

from ..service import notice_build as nb
from ..service.build import at
from ..service.notice_build import Office, as_user, book
from ..service.series_build import series_in

NOW = datetime(2026, 12, 7, tzinfo=UTC)


class ApiHost(nb.Host):
    """`decide()` as the rule; the caller from `X-User`, the tenant from `X-Tenant` (default acme)."""

    def get_tenant_id(self, request: Request) -> str:
        return request.headers.get("X-Tenant", nb.TENANT)

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None


@pytest.fixture
def app(db: Database) -> Any:
    return create_app(db, ApiHost(), load_entry_points=False, run_jobs=False, clock=lambda: NOW)


@pytest.fixture
def office(db: Database) -> Office:
    return nb.make_office(db)


@pytest.fixture
def host(app: Any) -> Scheduler:
    return scheduler_of(app)


def client(app: Any, user: str | None, tenant: str = nb.TENANT) -> TestClient:
    headers = {"X-Tenant": tenant} | ({"X-User": user} if user else {})
    return TestClient(app, headers=headers)


@pytest.fixture
def bob(app: Any) -> Iterator[TestClient]:
    with client(app, "bob") as c:
        yield c


def inbox(c: TestClient, **params: Any) -> dict[str, Any]:
    response = c.get("/v1/notices", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def unread(c: TestClient) -> int:
    response = c.get("/v1/notices/count")
    assert response.status_code == 200, response.text
    return response.json()["unread"]


def mark(c: TestClient, body: dict[str, Any]) -> None:
    response = c.post("/v1/notices/read", json=body)
    assert response.status_code == 204, response.text


def booked_for_bob(host: Scheduler, office: Office, count: int = 1) -> list[Any]:
    with as_user(host, "dana") as dana:
        made = [book(dana, office.meeting, office.bob, booked_for="bob", day=n) for n in range(count)]
    host.run_due_jobs()
    return made


def test_each_user_sees_their_own_notices_only(app: Any, host: Scheduler, office: Office, bob: TestClient) -> None:
    (made,) = booked_for_bob(host, office)
    (item,) = inbox(bob)["items"]
    assert (item["kind"], item["subject_kind"], item["subject_id"], item["level"]) == (
        "booking.booked_for_you", "booking", str(made.id), "full"
    )  # fmt: skip
    assert (item["title"], item["actor_name"], item["read_at"]) == ("A booking was made for you", "Dana", None)
    assert item["subject"]["id"] == str(made.id)
    assert unread(bob) == 1
    with client(app, "eve") as eve, client(app, "bob", "globex") as other:
        assert inbox(eve)["items"] == [] and unread(eve) == 0
        assert inbox(other)["items"] == [] and unread(other) == 0


def test_newest_first_in_pages(host: Scheduler, office: Office, bob: TestClient) -> None:
    made = booked_for_bob(host, office, 3)
    first = inbox(bob, limit=2)
    assert [i["subject_id"] for i in first["items"]] == [str(made[2].id), str(made[1].id)]
    second = inbox(bob, limit=2, after=first["next_cursor"])
    assert [i["subject_id"] for i in second["items"]] == [str(made[0].id)]
    assert second["next_cursor"] is None


def test_reading_marks_only_the_callers_notices(app: Any, host: Scheduler, office: Office, bob: TestClient) -> None:
    booked_for_bob(host, office, 3)
    ids = [i["id"] for i in inbox(bob)["items"]]
    with client(app, "eve") as eve:
        mark(eve, {"ids": ids})  # not hers: ignored
        mark(eve, {"all": True})
    assert unread(bob) == 3
    mark(bob, {"ids": [ids[0]]})
    assert unread(bob) == 2
    assert [i["id"] for i in inbox(bob, unread=True)["items"]] == ids[1:]
    assert inbox(bob)["items"][0]["read_at"] == NOW.isoformat().replace("+00:00", "Z")
    mark(bob, {"all": True})
    assert unread(bob) == 0 and inbox(bob, unread=True)["items"] == []
    mark(bob, {})


def test_a_notice_with_the_inbox_switched_off_isnt_listed(
    db: Database, host: Scheduler, office: Office, bob: TestClient
) -> None:
    booked_for_bob(host, office)
    with db.session(nb.TENANT) as s:
        s.execute(update(NoticeRecipient).values(inbox=False))
        s.commit()
    assert inbox(bob)["items"] == [] and unread(bob) == 0


def test_texts_in_the_callers_locale_and_zone(host: Scheduler, office: Office, bob: TestClient) -> None:
    booked_for_bob(host, office)
    (item,) = inbox(bob, locale="de", time_zone="Europe/Berlin")["items"]
    assert item["title"] == "Für Sie wurde eine Buchung angelegt"
    assert item["lines"][0] == "Wann: Montag, 14. Dezember 2026, 10:00 – Montag, 14. Dezember 2026, 11:00"


def test_each_notice_is_shown_at_the_callers_level_now(app: Any, host: Scheduler, office: Office) -> None:
    with as_user(host, "bob") as b:
        made = book(b, office.leave, office.bob, booked_for="bob", description="M-desc")
    with as_user(host, "chris") as chris:
        chris.bookings.approve(made.id, "M-comment")
    host.run_due_jobs()
    with client(app, "bob") as bob, client(app, "chris") as chris_client:
        (approved,) = inbox(bob)["items"]
        assert approved["level"] == "full" and approved["comment"] == "M-comment"
        assert approved["subject"]["description"] == "M-desc"
        assert "Comment: M-comment" in approved["lines"]
        (requested,) = inbox(chris_client)["items"]
        assert requested["level"] == "full"
        with as_user(host, "alice") as alice:
            alice.booking_types.update(office.leave.id, BookingTypePatch(privacy="private", private_label="Away"))
        (requested,) = inbox(chris_client)["items"]
        assert requested["level"] == "private" and requested["subject"]["label"] == "Away"
        response = chris_client.get("/v1/notices")
        assert "M-desc" not in response.text and "M-comment" not in response.text and "Leave" not in response.text
        with as_user(host, "alice") as alice:
            alice.bookings.delete(made.id)
        (gone,) = inbox(bob)["items"]
        assert (gone["level"], gone["subject"], gone["comment"]) == ("ids", None, None)
        assert "M-desc" not in bob.get("/v1/notices").text


def assign(s: Any, permissions: list[str], user: str, office: Office) -> uuid.UUID:
    role = s.roles.create(RoleIn(name=f"{user} {uuid.uuid4().hex[:6]}", permissions=permissions))
    given = s.role_assignments.create(
        RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=user), workspace_id=office.ws.id)
    )
    return given.id


def nurse_gina(host: Scheduler, office: Office) -> uuid.UUID:
    """Gina may view the workspace, and (the returned assignment) view private bookings and approve."""
    with as_user(host, "alice") as alice:
        assign(alice, ["workspace.view"], "gina", office)
        return assign(alice, ["booking.view_private", "booking.approve"], "gina", office)


def test_a_private_block_no_longer_on_the_timeline_isnt_shown(app: Any, host: Scheduler, office: Office) -> None:
    """The review of part A: level `private` shows what the timeline's `private_bookings` would, an active booking's
    block; a cancelled one shows nothing but ids."""
    nurse = nurse_gina(host, office)
    with as_user(host, "bob") as b:
        made = book(b, office.sick, office.bob, booked_for="bob", description="Flu")
    host.run_due_jobs()
    with as_user(host, "alice") as alice:
        alice.role_assignments.delete(nurse)
    with as_user(host, "bob") as b:
        b.bookings.cancel(made.id, "feeling better")
    host.run_due_jobs()
    with client(app, "gina") as gina:
        items = inbox(gina)["items"]
        assert [i["kind"] for i in items] == ["booking.requested"]  # told while she could approve it
        for item in items:
            assert (item["level"], item["subject"]) == ("ids", None), item
            assert not any(line.startswith("When:") for line in item["lines"]), item


def test_a_private_series_block_is_its_first_occurrence_still_on_the_timeline(
    app: Any, host: Scheduler, office: Office
) -> None:
    nurse = nurse_gina(host, office)
    with as_user(host, "bob") as b:
        made = b.series.create(
            series_in(
                office.sick, at(9), at(10), office.bob, rule="FREQ=WEEKLY;COUNT=3", booked_for="bob", description="X"
            )
        )
        b.bookings.delete(made.bookings[0].id)  # the first occurrence alone
    host.run_due_jobs()
    with as_user(host, "alice") as alice:
        alice.role_assignments.delete(nurse)
    with client(app, "gina") as gina:
        (item,) = [i for i in inbox(gina)["items"] if i["subject_kind"] == "series"]
        assert item["level"] == "private"
        assert item["subject"]["start"] == at(9, day=7).isoformat().replace("+00:00", "Z")
        assert item["subject"]["id"] == str(private_block_id(made.bookings[1].id))


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0},
        {"limit": 101},
        {"after": "!!"},
        {"after": "eA"},
        {"after": encode_text_cursor("²:x")},  # a digit to str.isdigit, not to int()
        {"after": encode_text_cursor("9" * 30 + ":x")},  # too large for the database
        {"time_zone": "Mars/Base"},
        {"locale": "x"},
    ],
)
def test_bad_parameters_are_refused(bob: TestClient, params: dict[str, Any]) -> None:
    assert bob.get("/v1/notices", params=params).status_code == 422


def test_an_actor_whose_name_cant_be_looked_up_is_named_by_id(
    db: Database, office: Office, host: Scheduler, bob: TestClient
) -> None:
    booked_for_bob(host, office)
    cast(ApiHost, host.hooks).fail_lookups = 1  # the actor's lookup, the first of the page
    (item,) = inbox(bob)["items"]
    assert item["actor_name"] == "dana"


def test_the_inbox_lists_without_get_user(db: Database, office: Office, host: Scheduler) -> None:
    """Hooks without `get_user` make no notices, but a host may drop it with notices stored: they still list."""
    booked_for_bob(host, office)

    class NoGetUserApi(nb.NoGetUser):
        def get_tenant_id(self, request: Request) -> str:
            return nb.TENANT

        def get_current_user(self, request: Request) -> User | None:
            user = request.headers.get("X-User")
            return User(id=user) if user else None

    bare = create_app(db, NoGetUserApi(), load_entry_points=False, run_jobs=False, clock=lambda: NOW)
    with client(bare, "bob") as bob:
        (item,) = inbox(bob)["items"]
        assert item["actor_name"] == "dana"


def test_a_notice_whose_kinds_plugin_is_gone_lists_with_a_title_of_the_cores(
    db: Database, office: Office, host: Scheduler
) -> None:
    """Deferred finding 193: after its plugin is removed, a notice still lists, with a general title in the caller's
    language instead of an empty one, and the subject's times, type and workspace."""
    booked_for_bob(host, office)
    bare = create_app(
        db, ApiHost(), load_entry_points=False, run_jobs=False, clock=lambda: NOW, disabled_plugins=["notices"]
    )
    with client(bare, "bob") as bob:
        (item,) = inbox(bob)["items"]
        assert item["title"] == "A notification about a booking"
        assert item["lines"][1:] == ["What: Meeting", "Where: Team"]
        (item,) = inbox(bob, locale="de")["items"]
        assert item["title"] == "Eine Benachrichtigung zu einer Buchung"


def test_ids_or_all_only(bob: TestClient) -> None:
    assert bob.post("/v1/notices/read", json={"ids": ["nope"]}).status_code == 422
    assert bob.post("/v1/notices/read", json={"every": True}).status_code == 422


def test_a_caller_is_needed(app: Any) -> None:
    with client(app, None) as anonymous:
        for response in (
            anonymous.get("/v1/notices"),
            anonymous.get("/v1/notices/count"),
            anonymous.post("/v1/notices/read", json={"all": True}),
        ):
            assert response.status_code == 401
