"""Reads across workspaces (M7 spec §3.5): `GET /v1/bookings` and `GET /v1/series` without `workspace_id`, with
`mine` (the caller's bookings: made by them, for them, or on their row) or `approvable` (requested ones they may
approve), in every workspace the caller may view, or approve in. Each item is as the caller may see it."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.schemas import ResourceOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from ..service import notice_build as nb
from ..service.build import at, booking_type, place, resource, workspace
from ..service.notice_build import Office, book, give
from ..service.series_build import Clock, series_in
from .build import error_items

WINDOW = {"from": at(0, day=-1).isoformat(), "to": at(0, day=390).isoformat()}


class ApiHost(nb.Host):
    """`decide()` as the rule, every check recorded; the caller from `X-User`, the tenant from `X-Tenant`."""

    def __init__(self) -> None:
        super().__init__()
        self.checks: list[AuthCheck] = []
        self.unviewable: set[object] = set()  # workspaces whose `workspace.view` is refused, whatever the roles

    def get_tenant_id(self, request: Request) -> str:
        return request.headers.get("X-Tenant", nb.TENANT)

    def get_current_user(self, request: Request) -> User | None:
        user = request.headers.get("X-User")
        return User(id=user, display_name=user.title()) if user else None

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        if check.action == "workspace.view" and check.workspace_id in self.unviewable:
            return False
        return super().authorize(check)


class World:
    """The notice office's Team, plus Lab (Bob a member, Chris an approver) and Secret (Bob has no role); Bob's row
    is in all three."""

    def __init__(self, db: Database, s: SchedulerSession, office: Office) -> None:
        self.db = db
        self.setup = s
        presets = {str(r.preset): s.roles.get(r.id) for r in s.roles.presets()}
        self.office = office
        self.lab: WorkspaceOut = workspace(s, "Lab")
        self.secret: WorkspaceOut = workspace(s, "Secret")
        self.lab_room: ResourceOut = resource(s, "Bench")
        self.secret_room: ResourceOut = resource(s, "Vault")
        for ws in (self.lab, self.secret):
            place(s, ws, self.office.bob)
        place(s, self.lab, self.lab_room)
        place(s, self.secret, self.secret_room)
        give(s, presets["member"].id, "user", "bob", self.lab)
        give(s, presets["approver"].id, "user", "chris", self.lab)
        self.lab_leave = booking_type(s, self.lab, "Lab leave", approval="required")
        self.lab_meeting = booking_type(s, self.lab, "Lab meeting")
        self.secret_meeting = booking_type(s, self.secret, "Secret meeting")


@pytest.fixture
def host() -> ApiHost:
    return ApiHost()


@pytest.fixture
def clock() -> Clock:
    return Clock(datetime(2026, 12, 7, tzinfo=UTC))


@pytest.fixture
def app(db: Database, host: ApiHost, clock: Clock) -> Any:
    return create_app(db, host, load_entry_points=False, run_jobs=False, clock=clock)


@pytest.fixture
def world(db: Database) -> Iterator[World]:
    office = nb.make_office(db)
    with Scheduler(db, load_entry_points=False).session(nb.TENANT, User(id="alice")) as s:
        yield World(db, s, office)


def client(app: Any, user: str, tenant: str = nb.TENANT) -> TestClient:
    return TestClient(app, headers={"X-Tenant": tenant, "X-User": user})


def ids(page: dict[str, Any]) -> list[str]:
    return [item["id"] for item in page["items"]]


def listed(app: Any, user: str, path: str = "/v1/bookings", **params: Any) -> dict[str, Any]:
    response = client(app, user).get(path, params=params)
    assert response.status_code == 200, response.text
    return response.json()


def as_alice(world: World) -> SchedulerSession:
    return world.setup


# --- mine ----------------------------------------------------------------------------------------------------------


def test_mine_finds_the_callers_bookings_in_every_workspace_they_may_view(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    with nb.as_user(Scheduler(world.db, nb.Host(), load_entry_points=False), "bob") as bob:
        made_by_bob = book(bob, o.meeting, o.rooms[0], day=1)
    for_bob = book(s, world.lab_meeting, world.lab_room, day=2, booked_for="bob")
    on_bobs_row = book(s, world.lab_meeting, o.bob, day=3, booked_for="dana")
    book(s, world.secret_meeting, o.bob, day=4, booked_for="bob")  # a workspace Bob may not view
    book(s, o.meeting, o.rooms[1], day=5)  # not Bob's
    expected = sorted(str(b.id) for b in (made_by_bob, for_bob, on_bobs_row))
    assert sorted(ids(listed(app, "bob", mine="true", **WINDOW))) == expected
    in_lab = listed(app, "bob", mine="true", workspace_id=str(world.lab.id), **WINDOW)
    assert sorted(ids(in_lab)) == sorted(str(b.id) for b in (for_bob, on_bobs_row))


def test_mine_shows_each_booking_as_the_caller_may_see_it(app: Any, world: World) -> None:
    """Sam's sick leave on Bob's row: Bob may see that it's there, not why. The list shows it exactly as
    `GET /v1/bookings/{id}` does, or leaves it out when that refuses."""
    s, o = as_alice(world), world.office
    sick = book(s, o.sick, o.bob, day=1, booked_for="sam")
    page = listed(app, "bob", mine="true", **WINDOW)
    single = client(app, "bob").get(f"/v1/bookings/{sick.id}")
    if single.status_code == 200:
        assert [item for item in page["items"] if item["id"] == str(sick.id)] == [single.json()]
    else:
        assert str(sick.id) not in ids(page)


def test_mine_needs_a_window_or_a_status_without_a_workspace(app: Any, world: World) -> None:
    response = client(app, "bob").get("/v1/bookings", params={"mine": "true"})
    assert error_items(response) == [("value.invalid", ["from"])]
    assert listed(app, "bob", mine="true", status="requested")["items"] == []


def test_without_a_workspace_a_filter_is_needed(app: Any, world: World) -> None:
    for path in ("/v1/bookings", "/v1/series"):
        response = client(app, "bob").get(path, params=WINDOW if path == "/v1/bookings" else {})
        assert error_items(response) == [("value.invalid", ["workspace_id"])], path


def test_many_bookings_the_caller_cant_see_dont_shorten_a_page(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    for n in range(150):  # private: an approver doesn't see them, so the list scans past them
        book(s, o.sick, o.rooms[n % 3], day=n // 3, booked_for="bob")
    for n in range(101):
        book(s, o.leave, o.rooms[n % 3], day=60 + n // 3, booked_for="bob")
    first = listed(app, "chris", approvable="true")
    assert len(first["items"]) == 100 and first["next_cursor"]
    second = listed(app, "chris", approvable="true", cursor=first["next_cursor"])
    assert len(second["items"]) == 1 and second["next_cursor"] is None


def test_include_works_across_workspaces(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    team = book(s, o.leave, o.rooms[0], day=1, booked_for="bob")
    lab = book(s, world.lab_leave, world.lab_room, day=2, booked_for="bob")
    page = listed(app, "chris", approvable="true", include="allowed,users")
    assert sorted(ids(page)) == sorted([str(team.id), str(lab.id)])
    assert set(page["allowed"]) == {str(team.id), str(lab.id)}
    assert all("approve" in actions for actions in page["allowed"].values())
    assert {"id": "bob", "display_name": "Bob"} in page["users"]


def test_another_tenants_user_of_the_same_id_sees_nothing(app: Any, world: World) -> None:
    """Globex's Bob owns globex, so `decide()` would let him see and approve anything: only the tenant filter keeps
    acme's Bob's bookings from him (the review's I5)."""
    s, o = as_alice(world), world.office
    mine = book(s, o.meeting, o.bob, day=1, booked_for="bob")
    requested = book(s, o.leave, o.rooms[0], day=2, booked_for="bob")
    assert str(mine.id) in ids(listed(app, "bob", mine="true", **WINDOW))  # acme's Bob: the checks below can fail
    assert str(requested.id) in ids(listed(app, "chris", approvable="true"))
    Scheduler(world.db, load_entry_points=False).bootstrap_owner("globex", "bob")
    other = client(app, "bob", tenant="globex")
    assert other.get("/v1/bookings", params={"mine": "true", **WINDOW}).json()["items"] == []
    assert other.get("/v1/bookings", params={"approvable": "true"}).json()["items"] == []
    assert other.get("/v1/series", params={"mine": "true"}).json()["items"] == []


# --- approvable ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("user", nb.USERS)
def test_approvable_lists_exactly_what_the_approve_endpoint_allows(app: Any, world: World, user: str) -> None:
    s, o = as_alice(world), world.office
    requested = [
        book(s, o.leave, o.rooms[0], day=1, booked_for="bob"),
        book(s, o.leave, o.rooms[1], day=1, booked_for="sam"),
        book(s, o.sick, o.rooms[2], day=1, booked_for="bob"),
        book(s, world.lab_leave, world.lab_room, day=1, booked_for="bob"),
        book(s, world.lab_leave, world.lab_room, day=2, booked_for="chris"),
    ]
    book(s, o.meeting, o.rooms[0], day=3, booked_for="bob")  # confirmed: nothing to approve
    page = listed(app, user, approvable="true")  # windowless
    approved = {
        str(b.id) for b in requested if client(app, user).post(f"/v1/bookings/{b.id}/approve").status_code == 200
    }
    assert (user, sorted(ids(page))) == (user, sorted(approved))


def test_approvable_leaves_out_a_workspace_the_caller_may_approve_in_but_not_view(
    app: Any, world: World, host: ApiHost
) -> None:
    """The review's I1: a host that refuses `workspace.view` in Lab while Chris may approve there. The single read
    refuses Lab's bookings, so the list leaves them out too, bookings and series."""
    s, o = as_alice(world), world.office
    team = book(s, o.leave, o.rooms[0], day=1, booked_for="bob")
    lab = book(s, world.lab_leave, world.lab_room, day=2, booked_for="bob")
    team_series = s.series.create(series_in(o.leave, at(9, day=3), at(10, day=3), o.rooms[1], booked_for="bob"))
    s.series.create(series_in(world.lab_leave, at(9, day=3), at(10, day=3), world.lab_room, booked_for="bob"))
    host.unviewable.add(world.lab.id)
    assert client(app, "chris").get(f"/v1/bookings/{lab.id}").status_code == 403
    page = listed(app, "chris", approvable="true")
    assert str(team.id) in ids(page)
    assert {item["workspace_id"] for item in page["items"]} == {str(o.ws.id)}
    assert ids(listed(app, "chris", "/v1/series", approvable="true")) == [str(team_series.id)]


def test_approvable_with_a_status_applies_both(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    book(s, o.leave, o.rooms[0], day=1, booked_for="bob")
    assert listed(app, "chris", approvable="true", status="confirmed")["items"] == []
    assert len(listed(app, "chris", approvable="true", status="requested")["items"]) == 1


def test_mine_and_approvable_together(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    own = book(s, o.leave, o.sam, day=1, booked_for="sam")
    book(s, o.leave, o.bob, day=1, booked_for="bob")
    book(s, o.meeting, o.sam, day=2, booked_for="sam")
    assert ids(listed(app, "sam", approvable="true", mine="true")) == [str(own.id)]


def test_someone_who_approves_nothing_reads_no_booking(app: Any, world: World, host: ApiHost) -> None:
    s, o = as_alice(world), world.office
    for n in range(5):
        book(s, o.leave, o.rooms[n % 3], day=n, booked_for="bob")
    host.checks.clear()
    assert listed(app, "eve", approvable="true")["items"] == []
    asked = {check.action for check in host.checks}
    assert "workspace.approve" in asked
    assert not asked & {"booking.view", "booking.approve"}


def test_an_empty_scope_answers_a_page_of_the_usual_shape_and_checks_the_cursor(app: Any, world: World) -> None:
    """The review's minor, promoted: someone who approves nothing gets `users: []` as anyone else, and a bad cursor is
    422 for them too."""
    page = listed(app, "eve", approvable="true", include="allowed,users")
    assert (page["items"], page["allowed"], page["users"]) == ([], {}, [])
    for path in ("/v1/bookings", "/v1/series"):
        response = client(app, "eve").get(path, params={"approvable": "true", "cursor": "garbage"})
        assert response.status_code == 422, (path, response.text)


# --- series --------------------------------------------------------------------------------------------------------


def test_series_mine_and_approvable_across_workspaces(app: Any, world: World, clock: Clock) -> None:
    s, o = as_alice(world), world.office
    team = s.series.create(series_in(o.leave, at(9, day=1), at(10, day=1), o.rooms[0], booked_for="bob"))
    lab = s.series.create(series_in(world.lab_meeting, at(9, day=1), at(10, day=1), o.bob, booked_for="dana"))
    s.series.create(series_in(world.secret_meeting, at(11, day=1), at(12, day=1), o.bob, booked_for="bob"))
    assert sorted(ids(listed(app, "bob", "/v1/series", mine="true"))) == sorted([str(team.id), str(lab.id)])
    assert ids(listed(app, "bob", "/v1/series", mine="true", workspace_id=str(world.lab.id))) == [str(lab.id)]
    assert ids(listed(app, "chris", "/v1/series", approvable="true")) == [str(team.id)]
    assert listed(app, "eve", "/v1/series", approvable="true")["items"] == []


def test_a_series_whose_requested_occurrences_have_started_isnt_approvable(
    app: Any, world: World, clock: Clock
) -> None:
    s, o = as_alice(world), world.office
    s.series.create(
        series_in(o.leave, at(9, day=1), at(10, day=1), o.rooms[0], rule="FREQ=WEEKLY;COUNT=2", booked_for="bob")
    )
    assert len(listed(app, "chris", "/v1/series", approvable="true")["items"]) == 1
    clock.now = at(12, day=8)  # both occurrences have started
    assert listed(app, "chris", "/v1/series", approvable="true")["items"] == []


def test_a_series_list_pages_past_series_the_caller_cant_approve(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    for n in range(3):
        s.series.create(series_in(o.sick, at(9, day=n), at(10, day=n), o.rooms[n], booked_for="bob"))
    wanted = s.series.create(series_in(o.leave, at(11, day=0), at(12, day=0), o.rooms[0], booked_for="bob"))
    first = listed(app, "chris", "/v1/series", approvable="true", limit=1)
    assert ids(first) == [str(wanted.id)]


def test_the_end_of_the_window_is_kept(app: Any, world: World) -> None:
    s, o = as_alice(world), world.office
    inside = book(s, o.meeting, o.bob, day=1, booked_for="bob")
    book(s, o.meeting, o.bob, day=9, booked_for="bob")
    window = {"from": at(0, day=1).isoformat(), "to": (at(0, day=1) + timedelta(days=2)).isoformat()}
    assert ids(listed(app, "bob", mine="true", **window)) == [str(inside.id)]
