"""Who approves a stage (M8 spec §3.2; part B plan, Task 3, decisions 1–4, 10, 19, 22, 25): the users and groups a
field names on the booking's resources, the holders of a stage's permission, and admins (escalation), all as
`decide()` answers them behind a real scheduler. Each test that a plain `booking.approve` would pass has a positive
control in it, which fails without the stage facts."""

import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass, replace
from typing import Any

import pytest
from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import PURGED_PRINCIPAL, FieldDef, FieldType
from open_scheduler.errors import Forbidden
from open_scheduler.hooks import AuthCheck, BookingFacts, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import (
    ApprovalStageIn,
    BookingTypeOut,
    BookingTypePatch,
    FieldApprovers,
    PermissionApprovers,
    ResourceOut,
    ResourcePatch,
    RoleIn,
    RoleOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import at, book, booking_type, place, resource, resource_type, workspace
from .series_build import Clock, repeat, week
from .test_decide_flows import give

MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
LEAD = ApprovalStageIn(key="lead", label="Team lead", approvers=FieldApprovers(field="manager"))
HR = ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve"))
GROUPS = {"hank": ("leads",)}  # the groups the host puts users in


def user(id: str) -> dict[str, str]:
    return {"kind": "user", "id": id}


class Hooks:
    """A host that answers with the model as it is, unless a test swaps `answer`."""

    def __init__(self) -> None:
        self.answer: Callable[[AuthCheck], bool] = decide

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return self.answer(check)


@dataclass
class Team:
    """Bob's row names Carol as his manager; Ivy's names the group `leads` (Hank is in it); Carol's names Carol. Bob,
    Carol, Gina, Hank and Ivy are members; Dana an approver (HR); Frank holds a custom role with `workspace.admin` and
    without `booking.approve`; Alice owns the tenant."""

    ws: WorkspaceOut
    bob: ResourceOut
    carol: ResourceOut
    ivy: ResourceOut
    vacation: BookingTypeOut  # lead (the manager field), then hr (booking.approve)
    presets: dict[str, RoleOut]


@pytest.fixture
def setup(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
    ws = workspace(setup, "Team", time_zone="Europe/Berlin")
    person = resource_type(setup, "Person", field_defs=[MANAGER])
    bob = resource(setup, "Bob", type_=person, user_id="bob", fields={"manager": [user("carol")]})
    carol = resource(setup, "Carol", type_=person, user_id="carol", fields={"manager": [user("carol")]})
    ivy = resource(setup, "Ivy", type_=person, user_id="ivy", fields={"manager": [{"kind": "group", "id": "leads"}]})
    for row in (bob, carol, ivy):
        place(setup, ws, row)
    vacation = booking_type(
        setup, ws, "Vacation", blocks=Blocks.EVERYWHERE, approval="required", approval_stages=[LEAD, HR]
    )
    give(setup, presets["owner"], "alice")
    for name in ("bob", "carol", "gina", "hank", "ivy"):
        give(setup, presets["member"], name, ws)
    give(setup, presets["approver"], "dana", ws)
    admin_only = setup.roles.create(RoleIn(name="Admins only", permissions=["workspace.view", "workspace.admin"]))
    give(setup, admin_only, "frank", ws)
    return Team(ws, bob, carol, ivy, vacation, presets)


@pytest.fixture
def hooks() -> Hooks:
    return Hooks()


@pytest.fixture
def as_(db: Database, hooks: Hooks, clock: Clock) -> Iterator[Callable[[str], SchedulerSession]]:
    scheduler = Scheduler(db, hooks, load_entry_points=False, clock=clock)
    with ExitStack() as stack:

        def open_session(name: str) -> SchedulerSession:
            who = User(id=name, display_name=name.title(), groups=GROUPS.get(name, ()))
            return stack.enter_context(scheduler.session("acme", who))

        yield open_session


def leave(s: SchedulerSession, team: Team, row: ResourceOut, day: int = 1) -> uuid.UUID:
    return book(s, team.vacation, at(9, day), at(17, day), row).id


# --- who approves which stage -------------------------------------------------------------------------------------


def test_the_named_lead_approves_the_lead_stage_and_not_hr(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team, team.bob)
    carol = as_("carol")
    assert carol.bookings.approve(id).approval_stage == "hr"  # a member, named in Bob's manager field
    with pytest.raises(Forbidden):
        carol.bookings.approve(id)
    assert as_("dana").bookings.approve(id).status == "confirmed"


def test_hr_approves_the_lead_stage_only_when_it_falls_back(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    id = leave(as_("bob"), team, team.bob)
    dana = as_("dana")
    with pytest.raises(Forbidden):
        dana.bookings.approve(id)  # Carol is Bob's manager: it's hers
    setup.resources.update(team.bob.id, ResourcePatch(fields={"manager": []}))
    assert dana.bookings.approve(id).approval_stage == "hr"  # nobody named: the holders of booking.approve


def test_an_admin_approves_any_stage(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """Decision 3: `workspace.admin` escalates, without `booking.approve`."""
    id = leave(as_("bob"), team, team.bob)
    frank = as_("frank")
    assert frank.bookings.approve(id).approval_stage == "hr"
    assert frank.bookings.approve(id).status == "confirmed"


def test_without_escalation_an_admin_approves_nothing() -> None:
    held = frozenset({"workspace.view", "workspace.admin"})
    facts = BookingFacts(own=False, involved=False, stage_permission="booking.approve")
    check = AuthCheck("acme", User(id="frank"), "booking.approve", None, uuid.uuid4(), facts, held)
    assert decide(check)
    assert not decide(replace(check, booking=replace(facts, escalation=False)))


def test_a_named_group_lets_its_members_approve(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("ivy"), team, team.ivy)
    with pytest.raises(Forbidden):
        as_("gina").bookings.approve(id)  # a member, not in the group
    assert as_("hank").bookings.approve(id).approval_stage == "hr"


def test_a_member_not_named_gets_403(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team, team.bob)
    with pytest.raises(Forbidden):
        as_("gina").bookings.approve(id)
    assert as_("carol").bookings.approve(id).approval_stage == "hr"  # the positive control


def test_field_naming_only_the_requester_falls_back(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """Review Focus 1: a lead requesting their own leave, on a row naming only themselves, waits for HR."""
    own = leave(as_("carol"), team, team.carol)
    with pytest.raises(Forbidden):
        as_("carol").bookings.approve(own)  # involved: only `booking.self_approve` would do
    assert as_("dana").bookings.approve(own).approval_stage == "hr"
    bobs = leave(as_("bob"), team, team.bob, day=3)
    assert as_("carol").bookings.approve(bobs).approval_stage == "hr"  # named on another's row, she approves


@pytest.mark.parametrize("values", [[], [dict(PURGED_PRINCIPAL)]])  # wrong shapes are refused when saved
def test_an_empty_or_unusable_field_falls_back(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession], values: list[dict[str, Any]]
) -> None:
    setup.resources.update(team.bob.id, ResourcePatch(fields={"manager": values}))
    id = leave(as_("bob"), team, team.bob)
    assert as_("dana").bookings.approve(id).approval_stage == "hr"


def test_a_host_may_allow_on_the_stage_fact_alone(
    team: Team, hooks: Hooks, as_: Callable[[str], SchedulerSession]
) -> None:
    """Spec §11: a host's own `authorize` reads `stage_approver`."""
    hooks.answer = lambda check: (
        check.booking is not None and check.booking.stage_approver if check.action == "booking.approve" else True
    )
    id = leave(as_("bob"), team, team.bob)
    with pytest.raises(Forbidden):
        as_("dana").bookings.approve(id)
    assert as_("carol").bookings.approve(id).approval_stage == "hr"


def test_host_ignoring_facts_keeps_m3(team: Team, hooks: Hooks, as_: Callable[[str], SchedulerSession]) -> None:
    """Review Focus 5: a host answering `booking.approve` by the permission alone approves as in M3."""
    hooks.answer = lambda check: (
        "booking.approve" in check.permissions if check.action == "booking.approve" else decide(check)
    )
    id = leave(as_("bob"), team, team.bob)
    with pytest.raises(Forbidden):
        as_("carol").bookings.approve(id)
    assert as_("dana").bookings.approve(id).approval_stage == "hr"
    assert as_("dana").bookings.approve(id).status == "confirmed"


# --- series (decision 22) -----------------------------------------------------------------------------------------


def test_a_series_is_approved_stage_by_stage(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    made = repeat(as_("bob"), team.vacation, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=2")
    carol, dana = as_("carol"), as_("dana")
    assert [x.id for x in carol.series.list(approvable=True).items] == [made.id]
    with pytest.raises(Forbidden):
        dana.series.approve(made.id)
    assert carol.series.approve(made.id).approval_stage == "hr"
    assert carol.series.list(approvable=True).items == []
    with pytest.raises(Forbidden):
        carol.series.approve(made.id)
    assert {b.status for b in dana.series.approve(made.id).bookings} == {"confirmed"}


# --- what the user is offered: the inbox, the workspace's actions, the timeline -----------------------------------


def test_the_lead_declines_a_series_with_a_date_ahead(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    """Review I3: declining a series declines the dates at its stage, as approving does; the date ahead waits for HR,
    who then declines the series at its new stage."""
    made = repeat(as_("bob"), team.vacation, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=3")
    carol = as_("carol")
    carol.bookings.approve(made.bookings[1].id)  # one ahead at hr
    declined = carol.series.decline(made.id)
    assert sorted(b.id for b in declined.bookings) == sorted([made.bookings[0].id, made.bookings[2].id])
    assert as_("dana").series.get(made.id).approval_stage == "hr"
    assert [b.id for b in as_("dana").series.decline(made.id).bookings] == [made.bookings[1].id]


def test_a_series_is_approved_only_when_no_date_waits(
    db: Database, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Review I3: the earliest date approved alone puts the series at hr; HR's approval confirms that date, while two
    wait at lead, so the event is `series.stage_approved`, never `series.approved`."""
    made = repeat(as_("bob"), team.vacation, week(1), week(1, 17), team.bob, rule="FREQ=WEEKLY;COUNT=3")
    as_("carol").bookings.approve(made.bookings[0].id)
    assert as_("dana").series.get(made.id).approval_stage == "hr"
    with db.session("acme") as s:
        before = max(s.scalars(select(Event.seq)))
    done = as_("dana").series.approve(made.id)
    with db.session("acme") as s:
        kinds = [e.type for e in s.scalars(select(Event).where(Event.seq > before).order_by(Event.seq))]
    assert "series.approved" not in kinds and "series.stage_approved" in kinds
    assert done.approval_stage == "lead"
    assert as_("alice").series.approve(made.id).approval_stage == "hr"
    with db.session("acme") as s:
        before = max(s.scalars(select(Event.seq)))
    assert as_("dana").series.approve(made.id).approval_stage is None
    with db.session("acme") as s:
        kinds = [e.type for e in s.scalars(select(Event).where(Event.seq > before).order_by(Event.seq))]
    assert "series.approved" in kinds


def test_the_inbox_lists_the_stages_the_user_approves(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    at_lead = leave(as_("bob"), team, team.bob)
    at_hr = leave(as_("bob"), team, team.bob, day=3)
    carol = as_("carol")
    carol.bookings.approve(at_hr)
    for scoped in (team.ws.id, None):
        assert [b.id for b in carol.bookings.list(scoped, approvable=True).items] == [at_lead]
    assert [b.id for b in as_("dana").bookings.list(None, approvable=True).items] == [at_hr]


def test_a_named_lead_is_offered_approve_in_the_workspace(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    actions = as_("carol").workspaces.list(include_actions=True).actions
    assert actions is not None and "approve" in actions[team.ws.id]
    gina = as_("gina").workspaces.list(include_actions=True).actions
    assert gina is not None and "approve" not in gina[team.ws.id]


def test_holding_a_stage_permission_offers_approve(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Decision 4: a stage's permission, here one that grants nothing else about approving."""
    planners = ApprovalStageIn(
        key="planning", label="Planning", approvers=PermissionApprovers(permission="booking.book_any")
    )
    setup.booking_types.update(team.vacation.id, BookingTypePatch(approval_stages=[planners]))
    planner = setup.roles.create(RoleIn(name="Planner+", permissions=["workspace.view", "booking.book_any"]))
    give(setup, planner, "paul", team.ws)
    actions = as_("paul").workspaces.list(include_actions=True).actions
    assert actions is not None and "approve" in actions[team.ws.id]
    id = leave(as_("bob"), team, team.bob)
    assert as_("paul").bookings.approve(id).status == "confirmed"


def test_the_timeline_offers_the_lead_approve(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team, team.bob)
    view = as_("carol").timeline(team.ws.id, start=at(0), end=at(24, 2))
    assert "approve" in view.allowed[id]
    hr = as_("gina").timeline(team.ws.id, start=at(0), end=at(24, 2))
    assert "approve" not in hr.allowed[id]


# --- comments and privacy (decisions 19, 25) ----------------------------------------------------------------------


def test_the_lead_still_sees_the_comments_once_confirmed(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = leave(as_("bob"), team, team.bob)
    as_("carol").bookings.approve(id, "Fine by me")
    as_("dana").bookings.approve(id, "Enjoy")
    assert [h.comment for h in as_("carol").bookings.history(id).items] == [None, "Fine by me", "Enjoy"]
    assert [h.comment for h in as_("gina").bookings.history(id).items] == [None, None, None]


def test_a_private_type_waits_for_someone_who_sees_it(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Decision 25: the named lead can't see a private type's booking, so can't approve it; an owner can."""
    setup.booking_types.update(team.vacation.id, BookingTypePatch(privacy="private"))
    id = leave(as_("bob"), team, team.bob)
    with pytest.raises(Forbidden):
        as_("carol").bookings.approve(id)
    assert as_("alice").bookings.approve(id).approval_stage == "hr"
