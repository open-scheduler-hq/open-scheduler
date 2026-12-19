"""Approvers by reference (M10 spec §3.5): a field stage may name a `resource` field, whose referenced resource's user
approves; a reference to nobody, to the requester's own row or to a deleted resource falls back to the holders of
`booking.approve`, and substitutes, the inbox, the workspace's actions and the event facts follow."""

import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import date

import pytest
from sqlalchemy import select

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    ApprovalStageIn,
    ApprovalSubstituteIn,
    BookingTypeOut,
    FieldApprovers,
    PermissionApprovers,
    ResourceOut,
    ResourcePatch,
    ResourceTypePatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import at, book, booking_type, place, problems, resource, resource_type, workspace
from .series_build import Clock
from .test_decide_flows import give
from .test_stage_approvers import Hooks

LEAD = ApprovalStageIn(key="lead", label="Lead", approvers=FieldApprovers(field="lead"))
CHECK = ApprovalStageIn(key="check", label="Check", approvers=PermissionApprovers(permission="booking.approve"))


@dataclass
class Team:
    """Ann's row references Lea's row as its lead, Lea's references Lea's own, Ned's references Nora's row (Nora has
    no user). Ann, Lea, Gina and Ned are members; Dana an approver; Alice owns the tenant."""

    ws: WorkspaceOut
    ann: ResourceOut
    lea: ResourceOut
    ned: ResourceOut
    nora: ResourceOut
    trip: BookingTypeOut  # lead (the reference), then check (booking.approve)


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def setup(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}
    ws = workspace(setup, "Team", time_zone="Europe/Berlin")
    member = resource_type(setup, "Member")
    member = setup.resource_types.update(
        member.id,
        ResourceTypePatch(
            field_defs=[FieldDef(key="lead", label="Lead", type=FieldType.RESOURCE, resource_type_ids=[member.id])]
        ),
    )
    lea = resource(setup, "Lea", type_=member, user_id="lea")
    setup.resources.update(lea.id, ResourcePatch(fields={"lead": str(lea.id)}))
    ann = resource(setup, "Ann", type_=member, user_id="ann", fields={"lead": str(lea.id)})
    nora = resource(setup, "Nora", type_=member)
    ned = resource(setup, "Ned", type_=member, user_id="ned", fields={"lead": str(nora.id)})
    for row in (ann, lea, ned):
        place(setup, ws, row)
    trip = booking_type(setup, ws, "Trip", blocks=Blocks.EVERYWHERE, approval="required", approval_stages=[LEAD, CHECK])
    give(setup, presets["owner"], "alice")
    for name in ("ann", "lea", "gina", "ned"):
        give(setup, presets["member"], name, ws)
    give(setup, presets["approver"], "dana", ws)
    return Team(ws, ann, lea, ned, nora, trip)


@pytest.fixture
def as_(db: Database, clock: Clock) -> Iterator[Callable[[str], SchedulerSession]]:
    scheduler = Scheduler(db, Hooks(), load_entry_points=False, clock=clock)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name)))


def trip(s: SchedulerSession, team: Team, row: ResourceOut, day: int = 1) -> uuid.UUID:
    return book(s, team.trip, at(9, day), at(17, day), row).id


def test_the_referenced_rows_user_approves(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = trip(as_("ann"), team, team.ann)
    with pytest.raises(Forbidden):
        as_("gina").bookings.approve(id)  # a member, not the lead
    with pytest.raises(Forbidden):
        as_("dana").bookings.approve(id)  # the lead stage is Lea's
    assert [b.id for b in as_("lea").bookings.list(None, approvable=True).items] == [id]
    actions = as_("lea").workspaces.list(include_actions=True).actions
    assert actions is not None and "approve" in actions[team.ws.id]
    assert as_("lea").bookings.approve(id).approval_stage == "check"


def test_a_reference_to_a_row_without_a_user_falls_back(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    id = trip(as_("ned"), team, team.ned)
    assert as_("dana").bookings.approve(id).approval_stage == "check"


def test_a_reference_to_the_requesters_own_row_falls_back(team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    own = trip(as_("lea"), team, team.lea)
    with pytest.raises(Forbidden):
        as_("lea").bookings.approve(own)  # involved
    assert as_("dana").bookings.approve(own).approval_stage == "check"


def test_a_reference_to_a_deleted_row_falls_back(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    id = trip(as_("ned"), team, team.ned)
    setup.resources.delete(team.nora.id)
    assert as_("dana").bookings.approve(id).approval_stage == "check"


def test_the_leads_substitute_approves(
    setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    id = trip(as_("ann"), team, team.ann)
    with pytest.raises(Forbidden):
        as_("gina").bookings.approve(id)
    setup.approval_substitutes.create(
        ApprovalSubstituteIn(user_id="lea", substitute_id="gina", start=date(2026, 12, 1), end=date(2026, 12, 31))
    )
    assert as_("gina").bookings.approve(id).approval_stage == "check"


def test_the_request_event_names_the_lead(db: Database, team: Team, as_: Callable[[str], SchedulerSession]) -> None:
    trip(as_("ann"), team, team.ann)
    with db.session("acme") as s:
        facts = s.scalars(select(Event.facts).where(Event.type == "booking.created")).one()
    assert [(stage["key"], stage.get("users")) for stage in facts["after"]["stages"]] == [
        ("lead", ["lea"]),
        ("check", None),
    ]


def test_a_stage_names_a_principals_or_a_resource_field(setup: SchedulerSession, team: Team) -> None:
    other = ApprovalStageIn(key="x", label="X", approvers=FieldApprovers(field="nothing"))
    with pytest.raises(ValidationFailed) as refused:
        booking_type(setup, team.ws, "Other", approval="required", approval_stages=[other])
    assert [p[2].get("reason") for p in problems(refused.value)] == ["stage_field_type"]
    assert booking_type(setup, team.ws, "Fine", approval="required", approval_stages=[LEAD]).name == "Fine"


def test_a_text_holding_a_rows_id_names_no_one(
    db: Database, setup: SchedulerSession, team: Team, as_: Callable[[str], SchedulerSession]
) -> None:
    """Only a `resource` field references (M10 spec §3.5): a device's text field `lead` holding Lea's row's id makes
    nobody the approver of the stage, in the check, the inbox, the workspace's actions and the event's facts."""
    device = resource_type(setup, "Device", field_defs=[FieldDef(key="lead", label="Lead", type=FieldType.TEXT)])
    drill = resource(setup, "Drill", type_=device, fields={"lead": str(team.lea.id)})
    place(setup, team.ws, drill)
    id = trip(as_("ann"), team, drill)
    with pytest.raises(Forbidden):
        as_("lea").bookings.approve(id)
    assert as_("lea").bookings.list(None, approvable=True).items == []
    with db.session("acme") as s:
        facts = s.scalars(select(Event.facts).where(Event.type == "booking.created")).one()
    assert facts["after"]["stages"][0]["users"] == []
    assert as_("dana").bookings.approve(id).approval_stage == "check"  # nobody named: booking.approve
