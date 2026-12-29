"""A calendar feed's fetch (M4 spec §12.4, §12.5): the address alone reads the feed, without signing in, as its owner
may see the timelines now; busy/free unless the feed asks for details, and private data stays home unless the server
and the owner's permissions let it out."""

import re
import threading
import time
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from icalendar import Calendar, Event
from sqlalchemy.exc import OperationalError

import open_scheduler.storage.db as storage
from open_scheduler.api import create_app
from open_scheduler.data_out import ics_fetch
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import private_block_id
from open_scheduler.storage import Database

from ..api.build import Lab, at, book, call, create, lab, problem
from ..service.test_worker import hold_for
from .build import Week, text, week
from .conftest import HeaderHooks

FEEDS = "/plugins/ics/feeds"
NOW = datetime(2026, 12, 10, 12, tzinfo=UTC)
ALICE = {"X-User": "alice"}
BOB = {"X-User": "bob"}


@dataclass
class Clock:
    now: datetime = NOW

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


def app(db: Database, hooks: HeaderHooks, clock: Clock, **settings: Any) -> FastAPI:
    """A host at the clock's time, whose `IcsPlugin` takes `settings`."""
    plugins = [IcsPlugin(**settings)]
    return create_app(db, hooks, plugins=plugins, clock=clock, load_entry_points=False, run_jobs=False)


@pytest.fixture
def client(db: Database, hooks: HeaderHooks, clock: Clock) -> Iterator[TestClient]:
    with TestClient(app(db, hooks, clock), headers=ALICE) as c:
        yield c


def as_bob(client: TestClient) -> TestClient:
    return TestClient(client.app, headers=BOB)


def subscribe(client: TestClient, **body: Any) -> str:
    """A new feed of the client's user, named "Lab": the path of its address."""
    return create(client, FEEDS, {"name": "Lab", **body})["path"]


def fetch(client: TestClient, path: str, **headers: str) -> httpx.Response:
    """A calendar app's request: nobody signed in."""
    return TestClient(client.app).get(path, headers=headers)


def events(response: httpx.Response) -> list[Event]:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "text/calendar; charset=utf-8"
    return Calendar.from_ical(response.content).events


def second(iso: str) -> datetime:
    """An API time to the second, as a calendar writes it."""
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).replace(microsecond=0)


def utc(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def private_to_bob(check: AuthCheck) -> bool:
    """Refuses Bob what private bookings hold: their details, and private fields."""
    if check.user.id != "bob":
        return False
    private = check.booking is not None and check.booking.private
    return check.action == "booking.view_private" or (check.action == "booking.view" and private)


def sick_leave(client: TestClient, w: Week, resource: str | None = None, **booking: Any) -> tuple[str, dict[str, Any]]:
    """A private type, "Sick leave" (label "Absent"), and a booking of it from 16:00 to 17:00 on Dec 14."""
    kind = create(
        client,
        "/booking-types",
        {"workspace_id": w.lab.workspace, "name": "Sick leave", "privacy": "private", "private_label": "Absent"},
    )["id"]
    made = create(
        client,
        "/bookings",
        {
            "booking_type_id": kind,
            "start": at(16),
            "end": at(17),
            "resources": [{"resource_id": resource or w.camera}],
            "description": "flu",
            **booking,
        },
    )
    return kind, made


# --- busy/free, details --------------------------------------------------------------------------------------------


def test_busy_only_a_feed_tells_when_and_nothing_more(client: TestClient) -> None:
    w = week(client)
    feed = Calendar.from_ical(fetch(client, subscribe(client)).content)
    assert feed.calendar_name == "Lab"
    early, allocation = feed.events  # in order of start
    assert (early.summary, allocation.summary) == ("Busy", "Busy")
    assert (early.uid, allocation.uid) == (f"{w.early['id']}@open-scheduler", f"{w.allocation['id']}@open-scheduler")
    assert (utc(14, 9), utc(14, 11, 30)) == (early.DTSTART, early.DTEND)
    assert (early.status, early.sequence) == ("CONFIRMED", w.early["version"])
    assert (w.allocation["status"], allocation.status) == ("confirmed", "TENTATIVE")
    assert early.DTSTAMP == early.LAST_MODIFIED == second(w.early["updated_at"])
    assert {name for name in early} == {
        "UID",
        "DTSTAMP",
        "LAST-MODIFIED",
        "SEQUENCE",
        "DTSTART",
        "DTEND",
        "STATUS",
        "TRANSP",
        "SUMMARY",
    }  # nothing else describes it


def test_busy_only_a_private_types_booking_looks_like_any_other(client: TestClient) -> None:
    """Without details, nothing in an event tells a private type's booking the owner may view from another: its own UID,
    status, stamp and sequence, as every such booking has; the type stays home all the same."""
    w = week(client)
    _, leave = sick_leave(client, w)
    response = fetch(client, subscribe(client, mine=False))
    early, _, sick = events(response)
    assert (sick.summary, sick.uid, sick.status, sick.sequence) == (
        "Busy",
        f"{leave['id']}@open-scheduler",
        "CONFIRMED",
        leave["version"],
    )
    assert sick.DTSTAMP == sick.LAST_MODIFIED == second(leave["updated_at"])
    assert {name for name in sick} == {name for name in early}
    assert "Absent" not in response.text and "Sick" not in response.text and "flu" not in response.text


def test_busy_is_said_in_the_feeds_language(client: TestClient) -> None:
    week(client)
    assert [e.summary for e in events(fetch(client, subscribe(client, locale="de-AT")))] == ["Belegt", "Belegt"]


def test_with_details_a_feed_names_the_type_and_resources_and_lists_the_fields(client: TestClient) -> None:
    week(client)
    early, allocation = events(fetch(client, subscribe(client, details=True)))
    assert (early.summary, early.categories) == ("Booking: Microscope", ["Booking"])
    assert early.description == 'Cells, "fixed"\nProject code: =cmd'
    assert (allocation.summary, allocation.categories) == ("Allocation: Microscope, Camera", ["Allocation"])
    assert allocation.description == "Project: P-1\nPlanned hours: 7.5\nPhase: Analysis"  # the private note stays home


def test_field_values_are_written_as_text_in_the_feeds_language(client: TestClient) -> None:
    fields = [
        {"key": "trained", "label": "Trained", "type": "boolean"},
        {"key": "due", "label": "Due", "type": "date"},
        {"key": "dose", "label": "Dose", "type": "number"},
        text("empty", "Empty"),
    ]
    rota = lab(client, "Rota", field_defs=fields)
    book(client, rota, at(9), at(10), fields={"trained": True, "due": "2026-12-24", "dose": 2.50})
    book(client, rota, at(11), at(12), fields={"trained": False})
    english = events(fetch(client, subscribe(client, details=True)))
    assert [e.description for e in english] == ["Trained: Yes\nDue: 2026-12-24\nDose: 2.5", "Trained: No"]
    german = events(fetch(client, subscribe(client, details=True, locale="de")))
    assert [e.description for e in german] == ["Trained: Ja\nDue: 2026-12-24\nDose: 2,5", "Trained: Nein"]


# --- privacy -------------------------------------------------------------------------------------------------------


def test_a_booking_the_owner_may_not_view_is_its_private_block(client: TestClient, hooks: HeaderHooks) -> None:
    w = week(client)
    _, leave = sick_leave(client, w)
    hooks.refuse = private_to_bob
    bob = as_bob(client)
    window = {"from": at(0), "to": at(0, day=15)}
    timeline = call(bob, "GET", f"/workspaces/{w.lab.workspace}/timeline", status=200, params=window)
    [block] = timeline["private_bookings"]
    for details, summary in ((True, "Absent"), (False, "Busy")):
        response = fetch(bob, subscribe(bob, mine=False, details=details))
        [event] = [e for e in events(response) if utc(14, 16) == e.DTSTART]
        assert event.uid == f"{block['id']}@open-scheduler"  # its block's, as the timeline gives it
        assert (event.summary, event.description, event.categories, event.status) == (summary, None, [], "")
        assert (event.DTSTAMP, event.LAST_MODIFIED, event.sequence) == (utc(14, 16), utc(14, 16), 0)  # nothing new
        assert "flu" not in response.text and leave["id"] not in response.text


def test_a_block_without_a_label_is_private_in_the_feeds_language(client: TestClient, hooks: HeaderHooks) -> None:
    week(client)
    hooks.refuse = lambda check: check.user.id == "bob" and check.action == "booking.view"
    bob = as_bob(client)
    assert {e.summary for e in events(fetch(bob, subscribe(bob, mine=False, details=True)))} == {"Private"}
    german = events(fetch(bob, subscribe(bob, mine=False, details=True, locale="de")))
    assert {e.summary for e in german} == {"Privat"}


def test_without_include_private_private_data_stays_home(client: TestClient) -> None:
    """Alice may see everything; her feed still holds no private type's booking and no private field."""
    w = week(client)
    _, leave = sick_leave(client, w)
    response = fetch(client, subscribe(client, mine=False, details=True))
    early, allocation, sick = events(response)
    assert (sick.uid, sick.summary, sick.description, sick.status) == (
        f"{private_block_id(uuid.UUID(leave['id']))}@open-scheduler",
        "Absent",
        None,
        "",
    )
    # Its own stamp and version, which the owner may know: a calendar app sees the block change.
    assert (sick.DTSTAMP, sick.LAST_MODIFIED, sick.sequence) == (second(leave["updated_at"]),) * 2 + (leave["version"],)
    assert "Note" not in str(allocation.description) and "secret" not in response.text and "flu" not in response.text
    assert early.summary == "Booking: Microscope"


def test_include_private_counts_while_the_server_allows_it_and_the_owner_may(
    db: Database, hooks: HeaderHooks, clock: Clock
) -> None:
    with TestClient(app(db, hooks, clock, allow_private=True), headers=ALICE) as c:
        w = week(c)
        _, leave = sick_leave(c, w)
        path = subscribe(c, mine=False, details=True, include_private=True)
        _, allocation, sick = events(fetch(c, path))
        assert (sick.uid, sick.summary, sick.description) == (
            f"{leave['id']}@open-scheduler",
            "Sick leave: Camera",
            "flu",
        )
        assert allocation.description == "Project: P-1\nPlanned hours: 7.5\nPhase: Analysis\nNote: secret"
        hooks.refuse = lambda check: check.action == "workspace.view_private"  # the owner no longer may
        _, allocation, sick = events(fetch(c, path))
        assert (sick.summary, allocation.description) == ("Absent", "Project: P-1\nPlanned hours: 7.5\nPhase: Analysis")
    hooks.refuse = lambda check: False
    with TestClient(app(db, hooks, clock)) as c:  # the same feed, on a server that keeps private data home
        response = fetch(c, path)
        assert [e.summary for e in events(response)][2] == "Absent"
        assert "secret" not in response.text and "flu" not in response.text


class GroupHooks(HeaderHooks):
    """`get_user` gives a user the groups `groups` names for them now, as a host's directory would."""

    def __init__(self) -> None:
        super().__init__()
        self.groups: dict[str, tuple[str, ...]] = {}

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        user = super().get_user(tenant_id, user_id)
        return None if user is None else user.model_copy(update={"groups": self.groups.get(user_id, ())})


def test_the_owner_is_read_as_the_host_knows_them_at_each_fetch(db: Database, clock: Clock) -> None:
    hooks = GroupHooks()
    hooks.refuse = lambda check: (
        check.user.id == "bob" and check.action == "booking.view" and "lab" not in check.user.groups
    )
    with TestClient(app(db, hooks, clock), headers=ALICE) as c:
        week(c)
        bob = as_bob(c)
        path = subscribe(bob, mine=False, details=True)
        assert [e.summary for e in events(fetch(c, path))] == ["Private", "Private"]
        hooks.groups["bob"] = ("lab",)  # the host puts Bob in the group
        assert [e.summary for e in events(fetch(c, path))] == ["Booking: Microscope", "Allocation: Microscope, Camera"]
        hooks.groups["bob"] = ()  # and takes him out again
        assert [e.summary for e in events(fetch(c, path))] == ["Private", "Private"]


# --- times ---------------------------------------------------------------------------------------------------------


def berlin_rota(client: TestClient) -> tuple[Lab, str]:
    """A workspace in Europe/Berlin with a type of whole days (`Lab.booking_type`) and one of minutes ("Shift")."""
    rota = lab(client, "Rota", granularity="day")
    call(client, "PATCH", f"/workspaces/{rota.workspace}", {"time_zone": "Europe/Berlin"}, status=200)
    shift = create(client, "/booking-types", {"workspace_id": rota.workspace, "name": "Shift", "granularity": "minute"})
    return rota, shift["id"]


def test_whole_days_are_dates_in_the_workspace_zone(client: TestClient, hooks: HeaderHooks) -> None:
    rota, shift = berlin_rota(client)
    book(client, rota, "2026-12-13T23:00:00Z", "2026-12-15T23:00:00Z")  # Dec 14 and 15 in Berlin
    book(client, rota, "2026-12-16T23:00:00Z", "2026-12-17T23:00:00Z", booking_type_id=shift)  # midnights, minutes
    days, minutes = events(fetch(client, subscribe(client)))
    assert (date(2026, 12, 14), date(2026, 12, 16)) == (days.DTSTART, days.DTEND)
    assert (utc(16, 23), utc(17, 23)) == (minutes.DTSTART, minutes.DTEND)
    hooks.refuse = lambda check: check.user.id == "bob" and check.action == "booking.view"
    bob = as_bob(client)
    blocks = events(fetch(bob, subscribe(bob, mine=False)))
    assert [(e.DTSTART, e.DTEND) for e in blocks] == [
        (date(2026, 12, 14), date(2026, 12, 16)),
        (date(2026, 12, 17), date(2026, 12, 18)),  # a block's type is unknown: midnights make it whole days
    ]


def test_half_days_whole_days_are_dates_too(client: TestClient) -> None:
    rota = lab(client, "Rota", granularity="half_day")
    call(client, "PATCH", f"/workspaces/{rota.workspace}", {"time_zone": "Europe/Berlin"}, status=200)
    book(client, rota, "2026-12-13T23:00:00Z", "2026-12-14T23:00:00Z")
    book(client, rota, "2026-12-15T11:00:00Z", "2026-12-15T23:00:00Z")  # the afternoon of Dec 15
    whole, half = events(fetch(client, subscribe(client)))
    assert (date(2026, 12, 14), date(2026, 12, 15)) == (whole.DTSTART, whole.DTEND)
    assert (utc(15, 11), utc(15, 23)) == (half.DTSTART, half.DTEND)


def test_a_day_no_longer_at_midnight_in_the_zone_is_times(client: TestClient) -> None:
    rota, _ = berlin_rota(client)
    book(client, rota, "2026-12-13T23:00:00Z", "2026-12-14T23:00:00Z")
    call(client, "PATCH", f"/workspaces/{rota.workspace}", {"time_zone": "UTC"}, status=200)
    [moved] = events(fetch(client, subscribe(client)))
    assert (utc(13, 23), utc(14, 23)) == (moved.DTSTART, moved.DTEND)


# --- what a feed holds -----------------------------------------------------------------------------------------------


def test_mine_resources_types_and_statuses_choose_the_bookings(client: TestClient) -> None:
    w = week(client)
    bench = create(client, "/resources", {"resource_type_id": w.lab.resource_type, "name": "Bench", "user_id": "bob"})
    create(client, f"/workspaces/{w.lab.workspace}/nodes", {"resource_id": bench["id"]})
    on_his_row = create(
        client,
        "/bookings",
        {
            "booking_type_id": w.lab.booking_type,
            "start": at(8),
            "end": at(9),
            "resources": [{"resource_id": bench["id"]}],
        },
    )  # made by Alice, on Bob's row
    for_him = book(client, w.lab, at(18), at(19), booked_for="bob")
    request = create(
        client, "/booking-types", {"workspace_id": w.lab.workspace, "name": "Request", "approval": "required"}
    )
    asked = book(client, w.lab, at(20), at(21), booking_type_id=request["id"])
    bob = as_bob(client)
    his = book(bob, w.lab, at(16), at(17))

    def uids(owner: TestClient, **body: Any) -> list[str]:
        return [str(e.uid).removesuffix("@open-scheduler") for e in events(fetch(owner, subscribe(owner, **body)))]

    made_by_alice = [on_his_row["id"], w.early["id"], w.allocation["id"], for_him["id"], asked["id"]]
    assert uids(client) == made_by_alice
    assert uids(bob) == [on_his_row["id"], his["id"], for_him["id"]]  # his row, his own, for him
    everything = [on_his_row["id"], w.early["id"], w.allocation["id"], his["id"], for_him["id"], asked["id"]]
    assert uids(bob, mine=False) == everything
    assert uids(client, resource_ids=[w.camera]) == [w.allocation["id"]]
    assert uids(client, booking_type_ids=[w.allocation_type, request["id"]]) == [w.allocation["id"], asked["id"]]
    assert uids(client, statuses=["requested"]) == [asked["id"]]
    assert uids(client, statuses=["confirmed"]) == made_by_alice[:-1]
    [tentative] = [e for e in events(fetch(client, subscribe(client))) if utc(14, 20) == e.DTSTART]
    assert tentative.status == "TENTATIVE"


def test_for_me_leaves_out_what_the_owner_made_for_others_and_for_nobody(client: TestClient) -> None:
    w = week(client)
    lab = w.lab
    people = create(client, "/resource-types", {"name": "Person", "people": True})["id"]

    def on(kind: str, name: str, start: int, **more: Any) -> dict[str, Any]:
        """A booking Alice makes at `start` on a new resource `name` of the type `kind`."""
        user = {"user_id": more.pop("user_id")} if "user_id" in more else {}
        row = create(client, "/resources", {"resource_type_id": kind, "name": name, **user})
        create(client, f"/workspaces/{lab.workspace}/nodes", {"resource_id": row["id"]})
        times = {"start": at(start), "end": at(start + 1), "resources": [{"resource_id": row["id"]}]}
        return create(client, "/bookings", {"booking_type_id": lab.booking_type, **times, **more})

    hers = on(lab.resource_type, "Bench 1", 7)
    on(lab.resource_type, "Bench 2", 8, booked_for="bob")
    on(lab.resource_type, "Bench 3", 9, booked_for=None)  # out of service, say
    on(people, "Bob", 10, user_id="bob")
    on(people, "Carol, without an account", 11)  # hers by default, though Carol's (M3 spec §2.3)
    [alice] = call(client, "GET", "/resources", status=200, params={"user_id": "alice"})["items"]
    create(client, f"/workspaces/{lab.workspace}/nodes", {"resource_id": alice["id"]})
    times = {"start": at(12), "end": at(13), "resources": [{"resource_id": alice["id"]}]}
    her_row = create(client, "/bookings", {"booking_type_id": lab.booking_type, **times, "booked_for": "bob"})

    def uids(**body: Any) -> set[str]:
        found = events(fetch(client, subscribe(client, booking_type_ids=[lab.booking_type], **body)))
        return {str(e.uid).removesuffix("@open-scheduler") for e in found}

    own = {w.early["id"], hers["id"], her_row["id"]}
    assert uids(for_me=True) == own
    assert uids(for_me=True, mine=False) == own  # the narrower of the two counts
    assert len(uids()) == len(own) + 4  # without it, all she made


def test_for_me_keeps_a_block_on_the_owners_row_only(client: TestClient, hooks: HeaderHooks) -> None:
    w = week(client)
    sick, _ = sick_leave(client, w)
    row = create(client, "/resources", {"resource_type_id": w.lab.resource_type, "name": "Bob", "user_id": "bob"})
    create(client, f"/workspaces/{w.lab.workspace}/nodes", {"resource_id": row["id"]})
    times = {"start": at(21), "end": at(22), "resources": [{"resource_id": row["id"]}]}
    create(client, "/bookings", {"booking_type_id": sick, **times, "booked_for": "alice"})
    hooks.refuse = private_to_bob
    bob = as_bob(client)
    assert [e.DTSTART for e in events(fetch(bob, subscribe(bob, for_me=True)))] == [utc(14, 21)]


def test_a_block_is_chosen_only_by_what_the_owner_may_see_of_it(client: TestClient, hooks: HeaderHooks) -> None:
    w = week(client)
    bench = create(client, "/resources", {"resource_type_id": w.lab.resource_type, "name": "Bench", "user_id": "bob"})
    create(client, f"/workspaces/{w.lab.workspace}/nodes", {"resource_id": bench["id"]})
    sick, _ = sick_leave(client, w)  # on the Camera
    create(
        client,
        "/bookings",
        {"booking_type_id": sick, "start": at(18), "end": at(19), "resources": [{"resource_id": bench["id"]}]},
    )  # on Bob's row
    hooks.refuse = private_to_bob
    bob = as_bob(client)

    def blocks(**body: Any) -> list[object]:
        return [e.DTSTART for e in events(fetch(bob, subscribe(bob, **body))) if e.status == ""]

    assert blocks(mine=False) == [utc(14, 16), utc(14, 18)]
    assert blocks() == [utc(14, 18)]  # his row
    assert blocks(mine=False, resource_ids=[w.camera]) == [utc(14, 16)]
    assert blocks(mine=False, booking_type_ids=[sick]) == []  # he can't tell a block's type
    assert blocks(mine=False, statuses=["confirmed"]) == []  # nor its status


def test_without_workspaces_a_feed_covers_each_one_the_owner_may_view_now(
    client: TestClient, hooks: HeaderHooks
) -> None:
    w = week(client)
    workshop = lab(client, "Workshop", resource="Lathe")
    book(client, workshop, at(16), at(17))
    every = subscribe(client)
    named = subscribe(client, workspace_ids=[workshop.workspace])
    assert len(events(fetch(client, every))) == 3
    hooks.refuse = lambda check: check.action == "workspace.view" and str(check.workspace_id) == workshop.workspace
    assert [str(e.uid) for e in events(fetch(client, every))] == [
        f"{w.early['id']}@open-scheduler",
        f"{w.allocation['id']}@open-scheduler",
    ]
    assert events(fetch(client, named)) == []  # named, but no longer the owner's to view
    hooks.refuse = lambda check: False
    call(client, "DELETE", f"/workspaces/{workshop.workspace}", status=204)
    assert events(fetch(client, named)) == []  # named, but gone


def test_the_window_runs_from_past_days_back_to_future_days_ahead(
    db: Database, hooks: HeaderHooks, clock: Clock
) -> None:
    with TestClient(app(db, hooks, clock, past_days=1, future_days=10), headers=ALICE) as c:
        rota = lab(c)  # now is Dec 10, 12:00: the window is from Dec 9, 12:00 to Dec 20, 12:00
        for start, end in (
            (utc(9, 10), utc(9, 12)),
            (utc(9, 12), utc(9, 12, 30)),
            (utc(20, 11), utc(20, 12)),
            (utc(20, 12), utc(20, 13)),
        ):
            book(c, rota, start.isoformat(), end.isoformat())
        assert [e.DTSTART for e in events(fetch(c, subscribe(c)))] == [utc(9, 12), utc(20, 11)]


def test_at_most_max_events_those_nearest_to_now_in_order_of_start(
    db: Database, hooks: HeaderHooks, clock: Clock
) -> None:
    with TestClient(app(db, hooks, clock, max_events=2), headers=ALICE) as c:
        rota = lab(c)
        for start in (utc(1, 10), utc(9, 10), utc(11, 9), utc(30, 10)):  # now is Dec 10, 12:00
            book(c, rota, start.isoformat(), (start + timedelta(hours=1)).isoformat())
        assert [e.DTSTART for e in events(fetch(c, subscribe(c)))] == [utc(9, 10), utc(11, 9)]


def test_a_feed_reads_its_own_tenant_only(client: TestClient) -> None:
    acme = week(client)
    globex_client = TestClient(client.app, headers={**ALICE, "X-Tenant": "globex"})
    globex = week(globex_client)  # the same user id, in another tenant
    mine = fetch(client, subscribe(client, mine=False)).text
    theirs = fetch(globex_client, subscribe(globex_client, mine=False)).text
    assert acme.early["id"] in mine and globex.early["id"] not in mine
    assert globex.early["id"] in theirs and acme.early["id"] not in theirs


# --- the address -------------------------------------------------------------------------------------------------


def test_the_address_alone_reads_the_feed(client: TestClient) -> None:
    week(client)
    path = subscribe(client)
    plain = fetch(client, path)
    elsewhere = fetch(client, path, **{"X-User": "mallory", "X-Tenant": "globex"})  # whoever asks
    assert (elsewhere.status_code, elsewhere.content) == (200, plain.content)


def test_a_wrong_rotated_or_deleted_secret_and_a_gone_owner_get_one_404(client: TestClient, hooks: HeaderHooks) -> None:
    week(client)
    wrong = problem(fetch(client, f"/v1/plugins/ics/f/{'A' * 43}.ics"), 404, "not_found")
    assert problem(fetch(client, "/v1/plugins/ics/f/%C3%28%00.ics"), 404, "not_found") == wrong
    rotated = create(client, FEEDS, {"name": "Rotated"})
    renewed = call(client, "POST", f"{FEEDS}/{rotated['id']}/rotate", status=200)
    assert problem(fetch(client, rotated["path"]), 404, "not_found") == wrong
    assert len(events(fetch(client, renewed["path"]))) == 2
    deleted = create(client, FEEDS, {"name": "Deleted"})
    call(client, "DELETE", f"{FEEDS}/{deleted['id']}", status=204)
    assert problem(fetch(client, deleted["path"]), 404, "not_found") == wrong
    hooks.gone.add("alice")  # the host no longer knows the owner
    assert problem(fetch(client, renewed["path"]), 404, "not_found") == wrong
    assert TestClient(client.app).head(renewed["path"]).status_code == 404
    hooks.gone.clear()
    assert len(events(fetch(client, renewed["path"]))) == 2


def test_an_etag_lets_a_calendar_app_skip_an_unchanged_feed(client: TestClient) -> None:
    w = week(client)
    path = subscribe(client)
    first = fetch(client, path)
    etag = first.headers["etag"]
    assert re.fullmatch(r'"[0-9a-f]{32}"', etag)
    assert first.headers["cache-control"] == "private, max-age=300"
    assert fetch(client, path).headers["etag"] == etag  # the same feed, the same tag
    for header in (etag, f"W/{etag}", f'"other", {etag}', "*"):
        same = fetch(client, path, **{"If-None-Match": header})
        assert (same.status_code, same.content) == (304, b""), header
        assert (same.headers["etag"], same.headers["cache-control"]) == (etag, "private, max-age=300")
    assert fetch(client, path, **{"If-None-Match": '"other"'}).status_code == 200
    call(client, "PATCH", f"/bookings/{w.early['id']}", {"end": at(12)}, status=200)
    changed = fetch(client, path, **{"If-None-Match": etag})
    assert changed.status_code == 200 and changed.headers["etag"] != etag


def test_a_feed_is_never_sniffed_as_another_type(client: TestClient) -> None:
    week(client)
    path = subscribe(client)
    got = fetch(client, path)
    same = fetch(client, path, **{"If-None-Match": got.headers["etag"]})
    head = TestClient(client.app).head(path)
    assert [r.headers["x-content-type-options"] for r in (got, same, head)] == ["nosniff"] * 3


def test_head_answers_the_headers_without_the_body(client: TestClient) -> None:
    week(client)
    path = subscribe(client)
    got = fetch(client, path)
    head = TestClient(client.app).head(path)
    assert (head.status_code, head.content) == (200, b"")
    for name in ("etag", "cache-control", "content-type"):
        assert head.headers[name] == got.headers[name]
    assert head.headers["content-length"] == str(len(got.content))


def test_a_fetch_whose_record_cant_be_written_still_serves_the_feed(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Recording the fetch is bookkeeping: a locked SQLite database or a read-only replica mustn't fail the feed."""
    week(client)
    feed = create(client, FEEDS, {"name": "Lab"})

    def locked(*args: object) -> object:
        raise OperationalError("UPDATE os_ics_feed", {}, Exception("database is locked"))

    monkeypatch.setattr(ics_fetch, "update", locked)
    assert len(events(fetch(client, feed["path"]))) > 0
    assert "last_fetched_at" in caplog.text and "database is locked" in caplog.text
    assert call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)["last_fetched_at"] is None


def test_a_fetch_doesnt_wait_to_be_recorded(
    client: TestClient, db: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """While a long write, such as a large import, holds SQLite's one write lock, the feed is served at once; a later
    fetch is recorded."""
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    week(client)
    feed = create(client, FEEDS, {"name": "Lab"})
    monkeypatch.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 1500)
    with db.system_write():
        started = time.monotonic()
        assert len(events(fetch(client, feed["path"]))) > 0
        assert time.monotonic() - started < 1
    assert "last_fetched_at" not in caplog.text  # nothing went wrong
    assert call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)["last_fetched_at"] is None
    fetch(client, feed["path"])
    assert call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)["last_fetched_at"] is not None


def test_an_ordinary_write_beside_a_fetch_doesnt_leave_it_unrecorded(
    client: TestClient, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    if db.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    week(client)
    feed = create(client, FEEDS, {"name": "Lab"})
    record = ics_fetch._record_fetch  # pyright: ignore[reportPrivateUsage]
    writers: list[threading.Thread] = []

    def beside_a_short_write(*args: Any) -> None:
        writers.append(hold_for(db, 0.01))
        record(*args)

    monkeypatch.setattr(ics_fetch, "_record_fetch", beside_a_short_write)

    def recorded() -> bool:
        assert len(events(fetch(client, feed["path"]))) > 0
        writers.pop().join()
        return call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)["last_fetched_at"] is not None

    assert any(recorded() for _ in range(10))  # not every time, should the machine be slow


def test_the_last_fetch_is_recorded_at_most_once_an_hour(client: TestClient, clock: Clock) -> None:
    week(client)
    feed = create(client, FEEDS, {"name": "Lab"})

    def last_fetched(response: httpx.Response) -> str:
        assert response.status_code in (200, 304)
        stored = call(client, "GET", f"{FEEDS}/{feed['id']}", status=200)
        assert stored["updated_at"] == feed["updated_at"]  # a fetch isn't a change of the feed
        return stored["last_fetched_at"]

    assert last_fetched(fetch(client, feed["path"])) == "2026-12-10T12:00:00Z"
    clock.now = NOW + timedelta(minutes=59)
    assert last_fetched(fetch(client, feed["path"])) == "2026-12-10T12:00:00Z"
    clock.now = NOW + timedelta(hours=1)
    response = fetch(client, feed["path"])
    assert last_fetched(response) == "2026-12-10T13:00:00Z"  # an hour on
    clock.now = NOW + timedelta(hours=2, minutes=1)
    etag = response.headers["etag"]
    assert last_fetched(fetch(client, feed["path"], **{"If-None-Match": etag})) == "2026-12-10T14:01:00Z"
