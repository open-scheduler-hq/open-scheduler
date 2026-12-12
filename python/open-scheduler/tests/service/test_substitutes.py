"""Substitutes (M8 spec §3.3; part B plan, Task 4, decisions 11, 15, 20, 24): a substitute approves the stages the user
they stand in for approves, through a field or (with `get_user`) the stage's permission, while the row is current in
the workspace's zone, never their own booking, never more than they could see, never as an admin, never transitively.
And who manages the rows."""

import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, NotFound, ValidationFailed
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import (
    ApprovalStageIn,
    ApprovalSubstituteIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    FieldApprovers,
    LiveBookingOp,
    PermissionApprovers,
    ResourceOut,
    RoleIn,
    RoleOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession, context
from open_scheduler.service.live import ViewerState
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import at, book, booking_type, issue_codes, place, resource, resource_type, workspace
from .series_build import Clock, series_in
from .test_decide_flows import give

MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
LEAD = ApprovalStageIn(key="lead", label="Team lead", approvers=FieldApprovers(field="manager"))
HR = ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve"))
NOW = datetime(2026, 12, 1, 9, tzinfo=UTC)  # a Tuesday, 10:00 in Berlin
TODAY = date(2026, 12, 1)
NAMES = {"alice", "bob", "carol", "dana", "ed", "frank", "gus", "nobody", "zed"}


class Hooks:
    """`decide()` as the rule, and a `get_user` that refuses to be asked inside an operation (decision 20)."""

    def __init__(self) -> None:
        self.lookups: list[str] = []

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        assert context._operation.get() is None, "get_user asked inside an operation"  # pyright: ignore[reportPrivateUsage]
        self.lookups.append(user_id)
        return User(id=user_id, display_name=f"{user_id.title()} Example") if user_id in NAMES else None


class NoLookup:
    """`decide()` without `get_user` (service mode without a directory)."""

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


@dataclass
class Team:
    """Bob's and Ed's rows name Carol as manager. Bob, Carol, Ed, Zed and Nobody's absence: members are Bob, Carol, Ed
    and Zed; Dana is an approver (HR); Frank holds `workspace.admin` without `booking.approve`; Gus the Admin preset;
    Alice owns the tenant."""

    ws: WorkspaceOut
    bob: ResourceOut
    ed: ResourceOut
    vacation: BookingTypeOut  # lead (manager field), then hr (booking.approve)
    presets: dict[str, RoleOut]


@pytest.fixture
def clock() -> Clock:
    return Clock(NOW)


@pytest.fixture
def setup(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", User(id="setup")) as session:
        yield session


def make_team(setup: SchedulerSession, name: str = "Team") -> Team:
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
    ws = workspace(setup, name, time_zone="Europe/Berlin")
    try:
        person = next(t for t in setup.resource_types.list().items if t.name == "Person")
    except StopIteration:
        person = resource_type(setup, "Person", field_defs=[MANAGER])
    rows = {r.name: r for r in setup.resources.list().items}
    manager = {"manager": [{"kind": "user", "id": "carol"}]}
    bob = rows.get("Bob") or resource(setup, "Bob", type_=person, user_id="bob", fields=manager)
    ed = rows.get("Ed") or resource(setup, "Ed", type_=person, user_id="ed", fields=manager)
    for row in (bob, ed):
        place(setup, ws, row)
    vacation = booking_type(
        setup, ws, "Vacation", blocks=Blocks.WORKSPACE, approval="required", approval_stages=[LEAD, HR]
    )
    if name == "Team":
        give(setup, presets["owner"], "alice")
    for user in ("bob", "carol", "ed", "zed"):
        give(setup, presets["member"], user, ws)
    give(setup, presets["approver"], "dana", ws)
    give(setup, presets["admin"], "gus", ws)
    admins = next((r for r in setup.roles.list().items if r.name == "Admins only"), None)
    admins = admins or setup.roles.create(RoleIn(name="Admins only", permissions=["workspace.view", "workspace.admin"]))
    give(setup, admins, "frank", ws)
    return Team(ws, bob, ed, vacation, presets)


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    return make_team(setup)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def as_(db: Database, hooks: Hooks, clock: Clock) -> Iterator[Callable[[str], SchedulerSession]]:
    scheduler = Scheduler(db, hooks, load_entry_points=False, clock=clock)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name, display_name=name.title())))


def leave(s: SchedulerSession, team: Team, row: ResourceOut | None = None, day: int = 3) -> uuid.UUID:
    return book(s, team.vacation, at(9, day), at(17, day), row or team.bob).id


def away(
    s: SchedulerSession,
    user: str,
    substitute: str,
    ws: WorkspaceOut | None,
    start: date = TODAY,
    end: date = TODAY + timedelta(days=6),
    note: str | None = None,
) -> uuid.UUID:
    data = ApprovalSubstituteIn(
        user_id=user, substitute_id=substitute, workspace_id=ws.id if ws else None, start=start, end=end, note=note
    )
    return s.approval_substitutes.create(data).id


# --- acting for someone ------------------------------------------------------------------------------------------


def test_a_substitute_approves_the_lead_stage_for_the_lead(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team)
    with pytest.raises(Forbidden):
        as_("ed").bookings.approve(id)  # not yet
    away(as_("carol"), "carol", "ed", team.ws)
    assert as_("ed").bookings.approve(id, "for Carol").approval_stage == "hr"
    last = as_("bob").bookings.history(id).items[-1]
    assert (last.stage, last.user_id, last.on_behalf_of) == ("lead", "ed", "carol")


class M3Hooks(Hooks):
    """An M3 host: `booking.approve` by the permission alone, whatever the stage facts say; it records them."""

    def __init__(self) -> None:
        super().__init__()
        self.seen: list[tuple[str, bool]] = []

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.approve":
            self.seen.append((check.user.id, bool(check.booking and check.booking.stage_approver)))
            return "booking.approve" in check.permissions
        return decide(check)


def test_the_host_keeps_the_last_word_on_a_substitute(db: Database, team: Team, clock: Clock) -> None:
    """Review C1: substitution is the fact `stage_approver`, which the host's `authorize` gets; an M3 host that
    answers by the permission alone refuses the substitute as it refuses the lead."""
    hooks = M3Hooks()
    scheduler = Scheduler(db, hooks, load_entry_points=False, clock=clock)
    with ExitStack() as stack:

        def as_(name: str) -> SchedulerSession:
            return stack.enter_context(scheduler.session("acme", User(id=name, display_name=name.title())))

        id = leave(as_("bob"), team)
        with pytest.raises(Forbidden):
            as_("carol").bookings.approve(id)  # the host says no to the named lead
        away(as_("carol"), "carol", "ed", team.ws)
        hooks.seen.clear()
        with pytest.raises(Forbidden):
            as_("ed").bookings.approve(id)
        assert ("ed", True) in hooks.seen  # the host was asked, with the substitute's fact
        assert as_("bob").bookings.get(id).approval_stage == "lead"


@pytest.mark.parametrize(
    ("now", "allowed"),
    [
        (datetime(2026, 12, 1, 22, 30, tzinfo=UTC), False),  # 23:30 on the 1st in Berlin
        (datetime(2026, 12, 1, 23, 30, tzinfo=UTC), True),  # 00:30 on the 2nd: the first day
        (datetime(2026, 12, 3, 22, 30, tzinfo=UTC), True),  # 23:30 on the 3rd: the last day
        (datetime(2026, 12, 3, 23, 30, tzinfo=UTC), False),  # 00:30 on the 4th
    ],
)
def test_a_row_counts_on_its_days_in_the_workspaces_zone(
    team: Team, as_: Callable[[str], SchedulerSession], clock: Clock, now: datetime, allowed: bool
) -> None:
    id = leave(as_("bob"), team, day=10)
    away(as_("carol"), "carol", "ed", team.ws, date(2026, 12, 2), date(2026, 12, 3))
    clock.now = now
    if allowed:
        assert as_("ed").bookings.approve(id).approval_stage == "hr"
    else:
        with pytest.raises(Forbidden):
            as_("ed").bookings.approve(id)


def test_a_tenant_wide_row_counts_in_every_workspace(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    other = make_team(setup, "Lab")
    away(as_("carol"), "carol", "ed", None)
    for t in (team, other):
        assert as_("ed").bookings.approve(leave(as_("bob"), t)).approval_stage == "hr"


def test_a_permission_stage_is_substituted_with_get_user(
    db: Database, team: Team, as_: Callable[[str], SchedulerSession], clock: Clock
) -> None:
    """Decision 11: Dana approves `hr` by her permission; Ed stands in, which needs `get_user` for Dana."""
    at_hr = leave(as_("bob"), team)
    as_("carol").bookings.approve(at_hr)
    away(as_("dana"), "dana", "ed", team.ws)
    lookupless = Scheduler(db, NoLookup(), load_entry_points=False, clock=clock)
    with lookupless.session("acme", User(id="ed")) as ed, pytest.raises(Forbidden):
        ed.bookings.approve(at_hr)
    assert as_("ed").bookings.approve(at_hr).status == "confirmed"
    assert as_("bob").bookings.history(at_hr).items[-1].on_behalf_of == "dana"


def test_a_field_stage_is_substituted_without_get_user(
    db: Database, team: Team, as_: Callable[[str], SchedulerSession], clock: Clock
) -> None:
    id = leave(as_("bob"), team)
    away(as_("carol"), "carol", "ed", team.ws)
    with Scheduler(db, NoLookup(), load_entry_points=False, clock=clock).session("acme", User(id="ed")) as ed:
        assert ed.bookings.approve(id).approval_stage == "hr"


def test_substitution_is_not_transitive(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team)
    away(as_("carol"), "carol", "ed", team.ws)
    away(as_("ed"), "ed", "zed", team.ws)
    with pytest.raises(Forbidden):
        as_("zed").bookings.approve(id)
    assert as_("ed").bookings.approve(id).approval_stage == "hr"  # the positive control


def test_an_admins_substitute_gets_no_escalation(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """Decision 1: Frank approves any stage only as an admin; his substitute gets nothing of it."""
    first, second = leave(as_("bob"), team), leave(as_("bob"), team, day=5)
    away(as_("frank"), "frank", "zed", team.ws)
    with pytest.raises(Forbidden):
        as_("zed").bookings.approve(first)
    assert as_("frank").bookings.approve(second).approval_stage == "hr"  # Frank himself may


def test_no_view_private_through_substitution(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    setup.booking_types.update(team.vacation.id, BookingTypePatch(field_defs=[NOTE]))
    id = book(as_("bob"), team.vacation, at(9, 3), at(17, 3), team.bob, fields={"note": "dentist"}).id
    away(as_("alice"), "alice", "ed", team.ws)  # the owner sees private fields
    assert "note" not in as_("ed").bookings.get(id).fields
    assert as_("alice").bookings.get(id).fields == {"note": "dentist"}  # the control


def test_the_user_stood_in_for_must_see_the_booking(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Decision 11 (review P1): Carol can't see a private type's bookings; neither may her substitute approve them."""
    private = booking_type(setup, team.ws, "Sick", approval="required", approval_stages=[LEAD], privacy="private")
    hidden = book(as_("bob"), private, at(9, 3), at(17, 3), team.bob).id
    shown = leave(as_("bob"), team)
    give(setup, setup.roles.create(RoleIn(name="Sees all", permissions=["workspace.view", "booking.view_private"])),
         "ed", team.ws)  # fmt: skip
    away(as_("carol"), "carol", "ed", team.ws)
    with pytest.raises(Forbidden):
        as_("ed").bookings.approve(hidden)
    assert as_("ed").bookings.approve(shown).approval_stage == "hr"


def test_substitute_never_approves_own_booking(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """Review Focus 2: Ed's row names Carol too; standing in for her doesn't let him approve his own leave."""
    own = leave(as_("ed"), team, team.ed)
    bobs = leave(as_("bob"), team)
    away(as_("carol"), "carol", "ed", team.ws)
    with pytest.raises(Forbidden):
        as_("ed").bookings.approve(own)
    assert as_("ed").bookings.approve(bobs).approval_stage == "hr"


def test_the_inbox_lists_what_the_substitute_may_approve(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team)
    assert as_("ed").bookings.list(None, approvable=True).items == []
    away(as_("carol"), "carol", "ed", team.ws)
    assert [b.id for b in as_("ed").bookings.list(None, approvable=True).items] == [id]


def test_get_user_is_asked_outside_operations(team: Team, hooks: Hooks, as_: Callable[[str], SchedulerSession]) -> None:
    at_hr = leave(as_("bob"), team)
    as_("carol").bookings.approve(at_hr)
    away(as_("dana"), "dana", "ed", team.ws)
    hooks.lookups.clear()
    as_("ed").bookings.approve(at_hr)  # the hook asserts it's never asked inside one
    assert "dana" in hooks.lookups


# --- managing the rows -------------------------------------------------------------------------------------------


def test_users_manage_their_own_rows(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    carol = as_("carol")
    id = away(carol, "carol", "ed", team.ws, note="On a course")
    assert [r.id for r in carol.approval_substitutes.list().items] == [id]
    with pytest.raises(Forbidden):
        away(as_("bob"), "carol", "zed", team.ws)  # someone else's
    carol.approval_substitutes.delete(id)
    assert carol.approval_substitutes.list().items == []


def test_the_substitute_may_delete_the_row(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = away(as_("carol"), "carol", "ed", team.ws)
    as_("ed").approval_substitutes.delete(id)
    with pytest.raises(NotFound):
        as_("carol").approval_substitutes.delete(id)


def test_admins_manage_others_rows_with_what_they_hold(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    with pytest.raises(Forbidden):
        away(as_("frank"), "carol", "ed", team.ws)  # workspace.admin without booking.approve
    id = away(as_("gus"), "carol", "ed", team.ws)  # the Admin preset holds both
    with pytest.raises(Forbidden):
        away(as_("gus"), "carol", "ed", None)  # a tenant-wide row needs tenant.admin
    away(as_("alice"), "carol", "zed", None)
    listed = {r.id for r in as_("gus").approval_substitutes.list(user="carol").items}
    assert id in listed
    with pytest.raises(Forbidden):
        as_("bob").approval_substitutes.list(user="carol")


def test_refusals(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    carol = as_("carol")
    cases = [
        (lambda: away(carol, "carol", "carol", team.ws), ("substitute.self", ("substitute_id",))),
        (
            lambda: away(carol, "carol", "ed", team.ws, TODAY, TODAY + timedelta(days=366)),
            ("substitute.too_long", ("end",)),
        ),
        (lambda: away(carol, "carol", "ed", team.ws, TODAY, TODAY - timedelta(days=1)), ("value.invalid", ("end",))),
        (lambda: away(carol, "carol", "nobody", team.ws), ("substitute.no_view", ("substitute_id",))),
    ]
    for attempt, expected in cases:
        with pytest.raises(ValidationFailed) as refused:
            attempt()
        assert issue_codes(refused.value) == [expected]
    assert away(carol, "carol", "ed", team.ws, TODAY, TODAY + timedelta(days=365))  # a year is fine


def test_a_user_has_at_most_fifty_open_rows(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    carol = as_("carol")
    for n in range(50):
        away(carol, "carol", "ed", team.ws, TODAY + timedelta(days=n), TODAY + timedelta(days=n))
    with pytest.raises(ValidationFailed) as refused:
        away(carol, "carol", "zed", team.ws)
    assert issue_codes(refused.value) == [("value.invalid", ("user_id",))]


def test_rows_are_events_without_their_note(db: Database, team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = away(as_("carol"), "carol", "ed", team.ws, note="Surgery")
    as_("carol").approval_substitutes.delete(id)
    with db.session("acme") as s:
        rows = list(s.scalars(select(Event).where(Event.subject_kind == "approval_substitute").order_by(Event.seq)))
    assert [e.type for e in rows] == ["approval_substitute.created", "approval_substitute.deleted"]
    assert all("note" not in e.data and "Surgery" not in str(e.data) for e in rows)
    assert all(e.workspace_id == team.ws.id for e in rows)


def test_the_list_names_both_sides_and_filters(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    other = make_team(setup, "Lab")
    here = away(as_("carol"), "carol", "ed", team.ws)
    there = away(as_("carol"), "carol", "zed", other.ws)
    page = as_("carol").approval_substitutes.list()
    assert {r.id for r in page.items} == {here, there}
    assert page.users == {"carol": "Carol Example", "ed": "Ed Example", "zed": "Zed Example"}
    assert [r.id for r in as_("carol").approval_substitutes.list(workspace_id=other.ws.id).items] == [there]
    assert [r.id for r in as_("ed").approval_substitutes.list().items] == [here]  # the substitute sees theirs


def test_the_list_shows_ids_when_the_directory_is_down(
    db: Database, hooks: Hooks, clock: Clock, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Deferred finding 312: names are only shown, so a `get_user` that raises leaves the users out, as every other
    list does, instead of failing it with a 500."""
    here = away(as_("carol"), "carol", "ed", team.ws)

    class Down(Hooks):
        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            raise RuntimeError("the directory is down")

    with Scheduler(db, Down(), load_entry_points=False, clock=clock).session("acme", User(id="carol")) as carol:
        page = carol.approval_substitutes.list()
    assert ([r.id for r in page.items], page.users) == ([here], {})


def test_another_tenants_rows_are_not_found(db: Database, team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = away(as_("carol"), "carol", "ed", team.ws)
    with Scheduler(db, load_entry_points=False).session("other", User(id="carol")) as stranger:
        assert stranger.approval_substitutes.list().items == []
        with pytest.raises(NotFound):
            stranger.approval_substitutes.delete(id)
        with pytest.raises(ValidationFailed):
            away(stranger, "carol", "ed", team.ws)  # the workspace isn't theirs


def test_purge_removes_the_rows_on_either_side(
    db: Database, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    away(as_("carol"), "carol", "ed", team.ws)
    away(as_("ed"), "ed", "zed", team.ws)
    kept = away(as_("bob"), "bob", "zed", team.ws)
    report = Scheduler(db, Hooks(), load_entry_points=False).purge_user("acme", "ed")
    assert report.approval_substitutes == 2
    assert [r.id for r in as_("zed").approval_substitutes.list().items] == [kept]


def test_the_live_stream_reloads_for_the_rows_people(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    ed, bob = as_("ed"), as_("bob")
    seen = {}
    for name, s in (("ed", ed), ("bob", bob)):
        seen[name] = (s.live.last_seq(), s.live.open(team.ws.id))
    away(as_("carol"), "carol", "ed", team.ws)
    for name, s in (("ed", ed), ("bob", bob)):
        seq, state = seen[name]
        ops = [op for _, found in s.live.changes(state, seq).items if not isinstance(found, str) for op in found]
        reasons = [getattr(op, "reason", None) for op in ops]
        assert ("approval_substitute" in reasons) == (name == "ed"), name


def test_deleting_a_workspace_deletes_its_rows(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    away(as_("carol"), "carol", "ed", team.ws)
    kept = away(as_("carol"), "carol", "zed", None)
    setup.workspaces.delete(team.ws.id)
    assert [r.id for r in as_("carol").approval_substitutes.list().items] == [kept]


def test_a_substitute_approves_a_series_for_the_lead(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    made = as_("bob").series.create(
        series_in(team.vacation, at(9, 3), at(17, 3), team.bob, rule="FREQ=WEEKLY;COUNT=2", booked_for="bob")
    )
    away(as_("carol"), "carol", "ed", team.ws)
    approved = as_("ed").series.approve(made.id)
    assert approved.approval_stage == "hr"
    last = as_("bob").bookings.history(approved.bookings[0].id).items[-1]
    assert (last.stage, last.user_id, last.on_behalf_of) == ("lead", "ed", "carol")


def test_a_substitute_never_confirms_at_once(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Confirming a request at once, by updating it to `confirmed`, isn't acting for anyone: a substitute's update is
    refused where only their substitution would allow it, and they approve it instead, "for" whom they stand in."""
    trip = booking_type(setup, team.ws, "Trip", approval="required", approval_stages=[LEAD])
    give(setup, team.presets["planner"], "ed", team.ws)  # updates others' bookings
    away(as_("carol"), "carol", "ed", team.ws)  # Bob's row names Carol
    made = book(as_("bob"), trip, at(9, 4), at(17, 4), team.bob, booked_for="bob")
    with pytest.raises(Forbidden):
        as_("ed").bookings.update(made.id, BookingPatch(status="confirmed"))
    assert as_("ed").bookings.approve(made.id).status == "confirmed"  # the control
    assert as_("bob").bookings.history(made.id).items[-1].on_behalf_of == "carol"


def _live_allowed(s: SchedulerSession, state: ViewerState, seq: int, booking: uuid.UUID) -> list[str]:
    """What the stream's last `booking` op for `booking` allows."""
    found = [
        op.allowed
        for _, ops in s.live.changes(state, seq).items
        if not isinstance(ops, str)
        for op in ops
        if isinstance(op, LiveBookingOp) and op.booking.id == booking
    ]
    assert found, "no booking op"
    return list(found[-1])


def test_a_substitutes_live_updates_offer_approve(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """The stream asks with the event's facts, which never substitute; a substitute is asked again as a read asks, so
    Ed's open timeline offers what a reload would (the whole-project review, I4): the lead's field stage, then HR's
    permission stage, for which `get_user` is asked outside the stream's reads."""
    away(as_("carol"), "carol", "ed", team.ws)
    ed = as_("ed")
    seq, state = ed.live.last_seq(), ed.live.open(team.ws.id)
    id = leave(as_("bob"), team)
    assert "approve" in _live_allowed(ed, state, seq, id)
    assert "approve" in ed.timeline(team.ws.id, start=at(0, 1), end=at(0, 20)).allowed[id]
    seq = ed.live.last_seq()
    as_("carol").bookings.approve(id)  # now at HR's stage, which Ed doesn't stand in for
    assert "approve" not in _live_allowed(ed, state, seq, id)
    seq = ed.live.last_seq()
    away(as_("dana"), "dana", "ed", team.ws)  # Dana approves HR's stage by her permission; Ed stands in for her
    batch = ed.live.changes(state, seq)  # the stream reloads, and looks up whom Ed stands in for before the next look
    assert [getattr(op, "reason", None) for _, ops in batch.items for op in ops] == ["approval_substitute"]
    as_("bob").bookings.update(id, BookingPatch(description="Back on the 9th"))
    assert "approve" in _live_allowed(ed, state, batch.last_seq, id)


def test_a_live_update_for_someone_elses_substitute_offers_nothing_more(
    team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    away(as_("carol"), "carol", "ed", team.ws)
    zed = as_("zed")
    seq, state = zed.live.last_seq(), zed.live.open(team.ws.id)
    id = leave(as_("bob"), team)
    assert "approve" not in _live_allowed(zed, state, seq, id)
