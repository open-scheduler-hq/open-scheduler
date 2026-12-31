"""Notices per approval stage (M8 spec §3.3, §3.4): a request goes to its current
stage's approvers (a field's users and groups' members, or a permission's holders), and to their current substitutes;
a stage approval to the next stage's approvers and the booking's people; "for <user>" names whom a substitute acted
for, by display name."""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import delete

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    ApprovalStageIn,
    ApprovalSubstituteIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    FieldApprovers,
    PermissionApprovers,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler
from open_scheduler.service.notice_views import notice_ref
from open_scheduler.storage import Database
from open_scheduler.storage.models import Notice, NoticeRecipient

from . import notice_build as nb
from .build import at, booking_type, place, resource, resource_type, workspace
from .notice_build import DirectoryHost, as_user, book, give
from .series_build import series_in

NOW = datetime(2026, 12, 7, 9, tzinfo=UTC)
MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
LEAD = ApprovalStageIn(key="lead", label="Team lead", approvers=FieldApprovers(field="manager"))
HR = ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve"))
HR_APPROVERS = {"alice", "dana"}  # the owner, tenant-wide, and the workspace's approver
NAMES = {"carol": "Carol Example", "dana": "Dana Example", "ed": "Ed Example", "gus": "Gus Example"}


@dataclass
class Team:
    ws: WorkspaceOut
    bob: ResourceOut  # manager: Carol
    hal: ResourceOut  # manager: the group "leads" (Gus)
    zoe: ResourceOut  # manager: only Zoe herself
    leave: BookingTypeOut  # lead, then hr


def host() -> DirectoryHost:
    hooks = DirectoryHost()
    for user in ("carol", "ed", "gus", "hal", "zoe"):
        hooks.known[user] = User(id=user, display_name=NAMES.get(user, user.title()))
    hooks.known["dana"] = User(id="dana", display_name=NAMES["dana"])
    hooks.groups["leads"] = ["gus"]
    hooks.known["gus"] = User(id="gus", display_name=NAMES["gus"], groups=("leads",))  # as the host knows him
    return hooks


@pytest.fixture
def hooks() -> DirectoryHost:
    return host()


@pytest.fixture
def scheduler(db: Database, hooks: DirectoryHost) -> Scheduler:
    return Scheduler(db, hooks, load_entry_points=False, clock=lambda: NOW)


@pytest.fixture
def team(db: Database) -> Team:
    """Alice owns the tenant; Bob, Carol, Ed, Gus, Hal and Zoe are members; Dana approves."""
    with Scheduler(db, load_entry_points=False).session(nb.TENANT, User(id="setup")) as s:
        presets = {str(r.preset): s.roles.get(r.id) for r in s.roles.presets()}
        ws = workspace(s, "Team")
        person = resource_type(s, "Person", field_defs=[MANAGER])
        rows = {
            name: resource(s, name.title(), type_=person, user_id=name, fields={"manager": manager})
            for name, manager in (
                ("bob", [{"kind": "user", "id": "carol"}]),
                ("hal", [{"kind": "group", "id": "leads"}]),
                ("zoe", [{"kind": "user", "id": "zoe"}]),
            )
        }
        for row in rows.values():
            place(s, ws, row)
        leave = booking_type(s, ws, "Leave", blocks=Blocks.WORKSPACE, approval="required", approval_stages=[LEAD, HR])
        give(s, presets["owner"].id, "user", "alice", None)
        for user in ("bob", "carol", "ed", "gus", "hal", "zoe"):
            give(s, presets["member"].id, "user", user, ws)
        give(s, presets["approver"].id, "user", "dana", ws)
        return Team(ws, rows["bob"], rows["hal"], rows["zoe"], leave)


def told(db: Database, scheduler: Scheduler) -> list[tuple[str, set[str]]]:
    """Make the due notices, then each new notice's kind and recipients, in the log's order; forgets them after."""
    nb.make_notices(scheduler)
    found = [(notice.kind, set(nb.recipients(db, notice))) for notice in nb.notices(db)]
    forget(db)
    return found


def clear(db: Database, scheduler: Scheduler) -> None:
    """Make the notices of the writes so far, then forget them."""
    nb.make_notices(scheduler)
    forget(db)


def forget(db: Database) -> None:
    with db.session(nb.TENANT) as s:
        s.execute(delete(NoticeRecipient))
        s.execute(delete(Notice))
        s.commit()


def request(scheduler: Scheduler, team: Team, row: ResourceOut | None = None, day: int = 0) -> uuid.UUID:
    row = row or team.bob
    with as_user(scheduler, row.user_id or "bob") as s:
        return book(s, team.leave, row, booked_for=row.user_id, day=day).id


def act(scheduler: Scheduler, user: str, action: str, id: uuid.UUID) -> None:
    with as_user(scheduler, user) as s:
        getattr(s.bookings, action)(id)


def away(scheduler: Scheduler, user: str, substitute: str) -> None:
    with as_user(scheduler, user) as s:
        s.approval_substitutes.create(
            ApprovalSubstituteIn(substitute_id=substitute, start=date(2026, 12, 1), end=date(2026, 12, 31))
        )


def test_a_request_goes_to_its_first_stage_only(db: Database, scheduler: Scheduler, team: Team) -> None:
    request(scheduler, team)
    assert told(db, scheduler) == [("booking.requested", {"carol"})]


def test_a_stage_nobody_named_can_act_on_tells_who_can(db: Database, scheduler: Scheduler, team: Team) -> None:
    """On a private type the named manager can't see the request (decision 25), so it waits for someone who
    can: the holders of `booking.approve` and `workspace.admin` hear of it, each still checked (Dana, without
    `booking.view_private` and without the lead stage, doesn't; Alice, the owner, does)."""
    with Scheduler(db, load_entry_points=False).session(nb.TENANT, User(id="setup")) as s:
        s.booking_types.update(team.leave.id, BookingTypePatch(privacy="private"))
    clear(db, scheduler)
    request(scheduler, team)
    assert told(db, scheduler) == [("booking.requested", {"alice"})]


def test_a_stage_approval_goes_to_the_next_stage_and_the_people(db: Database, scheduler: Scheduler, team: Team) -> None:
    id = request(scheduler, team)
    clear(db, scheduler)
    act(scheduler, "carol", "approve", id)
    assert told(db, scheduler) == [  # never Carol, the actor
        ("booking.requested", HR_APPROVERS),  # it now waits for them: "awaits your approval"
        ("booking.stage_approved", {"bob"}),
    ]
    act(scheduler, "dana", "approve", id)
    assert told(db, scheduler) == [("booking.approved", {"bob"})]


def test_the_next_stages_request_names_whose_it_is(db: Database, scheduler: Scheduler, team: Team) -> None:
    """At HR's stage the actor is the manager who approved the first: `{resource}` still names Bob (M10 spec §5.4)."""
    id = request(scheduler, team)
    clear(db, scheduler)
    act(scheduler, "carol", "approve", id)
    nb.make_notices(scheduler)
    asked = next(notice for notice in nb.notices(db) if notice.kind == "booking.requested")
    assert (asked.actor, notice_ref(asked).values) == ("carol", {"resource": "Bob"})


def test_a_group_in_the_field_reaches_its_members(db: Database, scheduler: Scheduler, team: Team) -> None:
    request(scheduler, team, team.hal)
    assert told(db, scheduler) == [("booking.requested", {"gus"})]


def test_a_field_naming_only_the_requester_falls_back_to_the_permission(
    db: Database, scheduler: Scheduler, team: Team
) -> None:
    request(scheduler, team, team.zoe)
    request(scheduler, team, team.bob, day=1)  # the same type's field stage, for the control
    assert told(db, scheduler) == [("booking.requested", HR_APPROVERS), ("booking.requested", {"carol"})]


def test_a_current_substitute_hears_of_the_request(db: Database, scheduler: Scheduler, team: Team) -> None:
    away(scheduler, "carol", "ed")
    request(scheduler, team)
    assert told(db, scheduler) == [("booking.requested", {"carol", "ed"})]


def test_a_permission_stage_reaches_its_holders_substitutes(db: Database, scheduler: Scheduler, team: Team) -> None:
    id = request(scheduler, team)
    away(scheduler, "dana", "ed")
    clear(db, scheduler)
    act(scheduler, "carol", "approve", id)
    assert told(db, scheduler) == [("booking.requested", {"ed", *HR_APPROVERS}), ("booking.stage_approved", {"bob"})]


def test_a_substitutes_approval_says_for_whom(db: Database, scheduler: Scheduler, team: Team) -> None:
    away(scheduler, "carol", "ed")
    id = request(scheduler, team)
    clear(db, scheduler)
    act(scheduler, "ed", "approve", id)
    nb.make_notices(scheduler)
    notice = next(notice for notice in nb.notices(db) if notice.kind == "booking.stage_approved")
    assert notice_ref(notice).values == {"on_behalf_of": "carol", "resource": "Bob", "stage": "HR"}
    for locale, said in (("en", "Acting for: Carol Example"), ("de", "In Vertretung für: Carol Example")):
        with as_user(scheduler, "bob") as bob:
            (item,) = bob.notices.list(locale=locale).items
        assert said in item.lines, (locale, item.lines)
    with as_user(scheduler, "dana") as dana:
        (item,) = dana.notices.list().items
    assert item.kind == "booking.requested"  # the next stage's approver is asked to act


def test_a_series_stage_approval_is_one_notice(db: Database, scheduler: Scheduler, team: Team) -> None:
    with as_user(scheduler, "bob") as bob:
        made = bob.series.create(
            series_in(team.leave, at(9, day=1), at(10, day=1), team.bob, rule="FREQ=WEEKLY;COUNT=3", booked_for="bob")
        )
    assert told(db, scheduler) == [("series.requested", {"carol"})]
    with as_user(scheduler, "carol") as carol:
        carol.series.approve(made.id)
    assert told(db, scheduler) == [("series.requested", HR_APPROVERS), ("series.stage_approved", {"bob"})]


@pytest.mark.parametrize("repeating", [False, True])
def test_a_stage_approval_says_who_it_waits_for_now(
    db: Database, scheduler: Scheduler, team: Team, repeating: bool
) -> None:
    """The stage's name, as it was when the notice was made: renamed later, what was said stays."""
    if repeating:
        with as_user(scheduler, "bob") as bob:
            weekly = series_in(
                team.leave, at(9, day=1), at(10, day=1), team.bob, rule="FREQ=WEEKLY;COUNT=3", booked_for="bob"
            )
            made = bob.series.create(weekly)
        with as_user(scheduler, "carol") as carol:
            carol.series.approve(made.id)
    else:
        act(scheduler, "carol", "approve", request(scheduler, team))
    nb.make_notices(scheduler)
    with as_user(scheduler, "alice") as alice:
        alice.booking_types.update(
            team.leave.id, BookingTypePatch(approval_stages=[LEAD, HR.model_copy(update={"label": "People team"})])
        )
    for locale, said in (("en", "Waiting for: HR"), ("de", "Wartet auf: HR")):
        with as_user(scheduler, "bob") as bob:
            (item,) = bob.notices.list(locale=locale).items
        assert item.kind.endswith(".stage_approved")
        assert said in item.lines, (locale, item.lines)


def test_a_moved_request_goes_back_to_the_lead(db: Database, scheduler: Scheduler, team: Team) -> None:
    id = request(scheduler, team)
    act(scheduler, "carol", "approve", id)
    clear(db, scheduler)
    with as_user(scheduler, "bob") as bob:
        before = bob.bookings.get(id)
        later = BookingPatch(start=before.start + timedelta(hours=1), end=before.end + timedelta(hours=1))
        bob.bookings.update(id, later)
    assert ("booking.requested", {"carol"}) in told(db, scheduler)


def test_a_restaged_request_goes_to_its_new_stage(db: Database, scheduler: Scheduler, team: Team) -> None:
    request(scheduler, team)
    clear(db, scheduler)
    with as_user(scheduler, "alice") as alice:  # the owner: left out, as the actor
        alice.booking_types.update(team.leave.id, BookingTypePatch(approval_stages=[HR]))
    assert ("booking.requested", HR_APPROVERS - {"alice"}) in told(db, scheduler)


def test_a_restaged_series_is_one_request_not_one_per_occurrence(
    db: Database, scheduler: Scheduler, team: Team
) -> None:
    """Deferred finding 308: a weekly series' requests moved to the new first stage are one `series.requested` to its
    approvers, not one notice (and email) per occurrence."""
    with as_user(scheduler, "bob") as bob:
        made = bob.series.create(
            series_in(team.leave, at(9, day=1), at(10, day=1), team.bob, rule="FREQ=WEEKLY;COUNT=10", booked_for="bob")
        )
    clear(db, scheduler)
    with as_user(scheduler, "alice") as alice:
        alice.booking_types.update(team.leave.id, BookingTypePatch(approval_stages=[HR]))
        assert alice.series.get(made.id).approval_stage == "hr"
    assert told(db, scheduler) == [("series.requested", HR_APPROVERS - {"alice"})]


def test_cancelling_at_a_later_stage_tells_that_stage(db: Database, scheduler: Scheduler, team: Team) -> None:
    id = request(scheduler, team)
    act(scheduler, "carol", "approve", id)
    clear(db, scheduler)
    act(scheduler, "bob", "cancel", id)
    assert told(db, scheduler) == [("booking.cancelled", HR_APPROVERS)]  # not Carol, the lead; Bob is the actor
