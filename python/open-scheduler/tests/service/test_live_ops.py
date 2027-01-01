"""What a viewer's stream sends (M3 spec §6.3): for each event, the ops that turn how its subject looked to the user
before the change into how it looks after, worked out from the event's data, changes and facts and the hook, never
from a booking query. Nothing when the view doesn't change; `reload` for what the ops don't carry; `forbidden` and
`gone` end the stream."""

import contextvars
import threading
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import ORMExecuteState

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import EventsExpired, Forbidden, NotFound
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BlockedPeriodIn,
    BookingAction,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    CalendarIn,
    LiveBookingOp,
    LiveOp,
    LiveOtherOp,
    LivePluginOp,
    LivePrivateOp,
    LiveReloadOp,
    OtherBookingTypeOut,
    OtherWorkspaceOut,
    Principal,
    PrivateBookingOut,
    QuotaAllowanceIn,
    QuotaGrantIn,
    QuotaIn,
    ResourceOut,
    ResourcePatch,
    ResourceTypePatch,
    RoleAssignmentIn,
    UserOut,
    WorkspaceOut,
    WorkspacePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.live import Ending
from open_scheduler.service.visibility import PRIVATE_BLOCK_NAMESPACE
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Workspace
from open_scheduler.storage.tenant import OSSession

from .build import alloc, at, book, booking_type, place, resource, workspace
from .rules import Decided, Rules, always, private_unless_involved
from .series_build import repeat, week

DAY = date(2026, 1, 1)

AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT, private=True)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)
TOPIC = FieldDef(key="topic", label="Topic", type=FieldType.TEXT, private=True)
EVERY_ACTION = ["update", "delete", "cancel", "approve"]


@dataclass
class Team:
    team: WorkspaceOut  # the workspace the viewer watches
    lab: WorkspaceOut
    bob: ResourceOut  # the user bob, in both trees
    room: ResourceOut  # in the team's tree
    van: ResourceOut  # in the lab's tree only
    meeting: BookingTypeOut  # public, with a private agenda and a public room
    sick: BookingTypeOut  # private, "Absent", needs approval, blocks everywhere
    training: BookingTypeOut  # the lab's: public, needs approval, blocks everywhere, a private topic
    checkup: BookingTypeOut  # the lab's: private, blocks everywhere
    local: BookingTypeOut  # the lab's: blocks the lab only


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def rules() -> Rules:
    return Rules()


@pytest.fixture
def vera(db: Database, rules: Rules) -> Iterator[SchedulerSession]:
    """Vera watches the team's timeline; she's in no booking unless one is booked for her."""
    with Scheduler(db, rules, load_entry_points=False).session("acme", User(id="vera")) as session:
        yield session


@pytest.fixture
def team(setup: SchedulerSession) -> Team:
    ours, lab = workspace(setup, "Team"), workspace(setup, "Lab")
    bob = resource(setup, "Bob", user_id="bob")
    room, van = resource(setup, "Room"), resource(setup, "Van")
    for ws, row in ((ours, bob), (ours, room), (lab, bob), (lab, van)):
        place(setup, ws, row)
    return Team(
        team=ours,
        lab=lab,
        bob=bob,
        room=room,
        van=van,
        meeting=booking_type(setup, ours, "Meeting", field_defs=[AGENDA, ROOM]),
        sick=booking_type(
            setup,
            ours,
            "Sick leave",
            blocks=Blocks.EVERYWHERE,
            privacy="private",
            private_label="Absent",
            approval="required",
        ),
        training=booking_type(
            setup, lab, "Training", blocks=Blocks.EVERYWHERE, approval="required", field_defs=[TOPIC], color="#336699"
        ),
        checkup=booking_type(setup, lab, "Checkup", blocks=Blocks.EVERYWHERE, privacy="private"),
        local=booking_type(setup, lab, "Local", blocks=Blocks.WORKSPACE),
    )


def now(s: SchedulerSession) -> int:
    return s.events.list().last_seq


def watch(s: SchedulerSession, ws: WorkspaceOut, after: int) -> list[list[LiveOp] | Ending]:
    """What the user's stream of the workspace sends for the events after `after` as they happen, when the hub's feed
    reads them (`Live.look_at`): each event's ops, or its ending. Catching up on the log (`Live.changes`) shows a
    booking only as it is now (tests/api/test_stream_catch_up.py)."""
    viewer = s.live.open(ws.id)
    with s._ctx.read() as raw:  # pyright: ignore[reportPrivateUsage]
        rows = list(raw.scalars(select(Event).where(Event.seq > after).order_by(Event.seq)))
    return [found for _, found in s.live.look_at(viewer, rows, after).items]


def brief(sent: list[list[LiveOp] | Ending]) -> list[list[tuple[str, object]] | Ending]:
    """Each op as its name and what it's about: the booking's or block's id, or the reason to reload."""

    def about(op: LiveOp) -> object:
        if isinstance(op, LiveBookingOp | LiveOtherOp):
            return op.booking.id
        if isinstance(op, LivePrivateOp):
            return op.block.id
        if isinstance(op, LiveReloadOp):
            return op.reason
        if isinstance(op, LivePluginOp):
            return op.subject_id
        return op.id

    return [found if isinstance(found, str) else [(op.op, about(op)) for op in found] for found in sent]


def block_id(booking_id: uuid.UUID) -> uuid.UUID:
    return uuid.uuid5(PRIVATE_BLOCK_NAMESPACE, str(booking_id))


def test_the_workspaces_bookings_come_as_they_change(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view_private"] = always
    start = now(setup)
    made = book(setup, team.meeting, at(9), at(10), team.room, fields={"agenda": "Plans", "room": "A"})
    setup.bookings.update(made.id, BookingPatch(description="Moved"))
    setup.bookings.cancel(made.id)  # leaves through its status
    gone = book(setup, team.meeting, at(11), at(12), team.room)
    setup.bookings.delete(gone.id)
    sent = watch(vera, team.team, start)
    assert brief(sent) == [
        [("booking", made.id)],
        [("booking", made.id)],
        [("booking_removed", made.id)],
        [("booking", gone.id)],
        [("booking_removed", gone.id)],
    ]
    first, second = sent[0][0], sent[1][0]
    assert isinstance(first, LiveBookingOp) and isinstance(second, LiveBookingOp)
    assert (first.booking.fields, first.booking.version, first.allowed) == ({"room": "A"}, 1, EVERY_ACTION)
    assert (second.booking.description, second.booking.version) == ("Moved", 2)


def test_what_the_user_may_do_comes_with_the_booking(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.approve"] = lambda check: check.booking is not None and not check.booking.involved
    start = now(setup)
    book(setup, team.meeting, at(9), at(10), team.room)
    book(setup, team.meeting, at(11), at(12), team.room, booked_for="vera")
    allowed = [op.allowed for found in watch(vera, team.team, start) for op in found if isinstance(op, LiveBookingOp)]
    assert allowed == [["update", "delete", "cancel", "view_private"], [*EVERY_ACTION, "view_private"]]


class Directory(Rules):
    """A host that looks people up; `asked`, whom it was asked about."""

    def __init__(self, db: Database) -> None:
        super().__init__()
        self.asked: list[str] = []
        self._db = db

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        assert self._db.engine.pool.status() == self.idle  # the look has given its connection back
        self.asked.append(user_id)
        return None if user_id == "gone" else User(id=user_id, display_name=user_id.title())

    idle = ""


def test_a_booking_comes_with_the_names_of_its_people(db: Database, setup: SchedulerSession, team: Team) -> None:
    """Whoever is booked for the first time since the timeline was read isn't in its `users` (M5 spec §12.5)."""
    hooks = Directory(db)
    hooks.refuse["booking.view"] = private_unless_involved
    hooks.idle = db.engine.pool.status()
    with Scheduler(db, hooks, load_entry_points=False).session("acme", User(id="vera")) as vera:
        start = now(setup)
        made = book(setup, team.meeting, at(9), at(10), team.room, booked_for="bob")
        book(setup, team.meeting, at(11), at(12), team.room, booked_for="gone")
        book(setup, team.sick, at(13), at(14), team.room, booked_for="zed")  # a block, which names nobody
        book(setup, team.training, at(15), at(16), team.bob, booked_for="dave")  # another workspace's
        setup.bookings.cancel(made.id)
        sent = [op for found in watch(vera, team.team, start) if not isinstance(found, str) for op in found]
        assert [op.op for op in sent] == ["booking", "booking", "private", "other", "booking_removed"]
        named = [op.users for op in sent if isinstance(op, LiveBookingOp)]
        bob, by = UserOut(id="bob", display_name="Bob"), UserOut(id="setup", display_name="Setup")
        assert named == [[bob, by], [by]]
        assert sorted(hooks.asked) == ["bob", "gone", "setup"]


def test_a_stream_asks_for_a_name_once(db: Database, setup: SchedulerSession, team: Team) -> None:
    hooks = Directory(db)
    hooks.idle = db.engine.pool.status()
    with Scheduler(db, hooks, load_entry_points=False).session("acme", User(id="vera")) as vera:
        viewer, start = vera.live.open(team.team.id), now(setup)
        for hour in (9, 11):
            book(setup, team.meeting, at(hour), at(hour + 1), team.room, booked_for="bob")
            batch = vera.live.changes(viewer, start)
            start = batch.last_seq
            [(_, ops)] = batch.items
            assert [[user.id for user in op.users] for op in ops if isinstance(op, LiveBookingOp)] == [["bob", "setup"]]
        assert sorted(hooks.asked) == ["bob", "setup"]


def test_a_removed_or_renamed_persons_name_leaves_the_stream_at_its_next_check(
    db: Database, setup: SchedulerSession, team: Team
) -> None:
    """Who asked to be forgotten isn't named for as long as the stream lives (15 minutes), only up to its next check."""

    class Changing(Directory):
        known: dict[str, User | None]

        def get_user(self, tenant_id: str, user_id: str) -> User | None:
            found = super().get_user(tenant_id, user_id)
            return self.known.get(user_id, found)

    hooks = Changing(db)
    hooks.known = {}
    hooks.idle = db.engine.pool.status()
    with Scheduler(db, hooks, load_entry_points=False).session("acme", User(id="vera")) as vera:
        viewer, start = vera.live.open(team.team.id), now(setup)

        def named(hour: int, person: str) -> list[str]:
            nonlocal start
            book(setup, team.meeting, at(hour), at(hour + 1), team.room, booked_for=person)
            batch = vera.live.changes(viewer, start)
            start = batch.last_seq
            [(_, [op])] = batch.items
            assert isinstance(op, LiveBookingOp)
            return [user.display_name for user in op.users]

        assert [named(9, "bob"), named(10, "gerda")] == [["Bob", "Setup"], ["Gerda", "Setup"]]
        hooks.known = {"bob": User(id="bob", display_name="Robert"), "gerda": None}
        assert vera.live.recheck(viewer) is None
        assert [named(11, "bob"), named(12, "gerda")] == [["Robert", "Setup"], ["Setup"]]


def test_a_stream_asks_for_somebody_unknown_once_until_its_next_check(
    db: Database, setup: SchedulerSession, team: Team
) -> None:
    hooks = Directory(db)
    hooks.idle = db.engine.pool.status()
    with Scheduler(db, hooks, load_entry_points=False).session("acme", User(id="vera")) as vera:
        viewer, start = vera.live.open(team.team.id), now(setup)

        def asked(hour: int) -> int:
            """How often the host was asked for `gone` so far, after one more booking for them."""
            nonlocal start
            book(setup, team.meeting, at(hour), at(hour + 1), team.room, booked_for="gone")
            start = vera.live.changes(viewer, start).last_seq
            return hooks.asked.count("gone")

        assert [asked(9), asked(10)] == [1, 1]
        assert vera.live.recheck(viewer) is None
        assert [asked(11), asked(12)] == [2, 2]  # the host may know them by now


def test_a_host_that_looks_nobody_up_names_nobody(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    start = now(setup)
    book(setup, team.meeting, at(9), at(10), team.room, booked_for="bob")
    [[op]] = watch(vera, team.team, start)
    assert isinstance(op, LiveBookingOp) and op.users == []


def test_the_op_says_whether_the_user_may_see_the_bookings_private_fields(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    """`view_private` for a booking of a type with private fields, as in the timeline (M5 spec §3.3)."""
    start = now(setup)
    book(setup, team.meeting, at(9), at(10), team.room, fields={"agenda": "Plans", "room": "A"})
    book(setup, team.sick, at(11), at(12), team.room)  # a type without private fields

    def allowed() -> list[list[BookingAction]]:
        return [op.allowed for found in watch(vera, team.team, start) for op in found if isinstance(op, LiveBookingOp)]

    assert allowed() == [[*EVERY_ACTION, "view_private"], EVERY_ACTION]
    rules.checks.clear()
    rules.refuse["booking.view_private"] = always
    assert allowed() == [EVERY_ACTION, EVERY_ACTION]
    asked = [check.action for check in rules.checks if check.action == "booking.view_private"]
    assert asked == ["booking.view_private"]  # once, for the meeting: hiding its fields and the hint share it


def test_a_private_booking_is_a_block_that_changes_only_when_it_moves(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    """Vera learns that the block moved, not that the sick leave was approved or its note edited."""
    rules.refuse["booking.view"] = private_unless_involved
    start = now(setup)
    sick = book(setup, team.sick, at(0), at(24), team.room)
    setup.bookings.approve(sick.id, "Get well")
    setup.bookings.update(sick.id, BookingPatch(description="Flu"))
    setup.bookings.update(sick.id, BookingPatch(end=at(48)))
    setup.bookings.delete(sick.id)
    sent = watch(vera, team.team, start)
    block = block_id(sick.id)
    assert brief(sent) == [[("private", block)], [("private", block)], [("private_removed", block)]]
    assert sent[0][0] == LivePrivateOp(
        op="private",
        block=PrivateBookingOut(id=block, resources=sick.resources, start=at(0), end=at(24), label="Absent"),
    )


def test_a_booking_leaves_one_list_before_it_joins_another(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = private_unless_involved
    made = book(setup, team.meeting, at(9), at(10), team.room)
    start = now(setup)
    setup.bookings.update(made.id, BookingPatch(booking_type_id=team.sick.id))
    setup.bookings.update(made.id, BookingPatch(booked_for="vera"))  # now she's in it
    setup.bookings.update(made.id, BookingPatch(booked_for="chris"))
    setup.bookings.update(made.id, BookingPatch(booking_type_id=team.meeting.id))
    block = block_id(made.id)
    assert brief(watch(vera, team.team, start)) == [
        [("booking_removed", made.id), ("private", block)],
        [("private_removed", block), ("booking", made.id)],
        [("booking_removed", made.id), ("private", block)],
        [("private_removed", block), ("booking", made.id)],
    ]


def test_another_workspaces_booking_the_user_may_view_comes_with_its_names(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view_private"] = always
    start = now(setup)
    training = book(setup, team.training, at(9), at(10), team.bob, fields={"topic": "Safety"})
    setup.bookings.approve(training.id)
    setup.bookings.update(training.id, BookingPatch(resources=[alloc(team.van)]))  # off the team's tree
    setup.bookings.update(training.id, BookingPatch(end=at(11)))
    book(setup, team.local, at(9), at(10), team.bob)  # blocks the lab only
    sent = watch(vera, team.team, start)
    assert brief(sent) == [[("other", training.id)], [("other", training.id)], [("other_removed", training.id)]]
    other = sent[0][0]
    assert isinstance(other, LiveOtherOp)
    assert other.booking.fields == {}
    assert (other.booking_type, other.workspace) == (
        OtherBookingTypeOut(id=team.training.id, workspace_id=team.lab.id, name="Training", color="#336699"),
        OtherWorkspaceOut(id=team.lab.id, name="Lab"),
    )


def test_another_workspaces_booking_the_user_may_not_view_reloads_only_when_its_busy_share_changes(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = lambda check: check.workspace_id == team.lab.id
    start = now(setup)
    made = book(setup, team.training, at(9), at(10), team.bob, fields={"topic": "Safety"})  # starts counting
    setup.bookings.approve(made.id)  # counts the same
    setup.bookings.update(made.id, BookingPatch(fields={"topic": "Fire"}, description="Drill"))
    setup.bookings.update(made.id, BookingPatch(end=at(11)))
    setup.bookings.update(made.id, BookingPatch(resources=[alloc(team.bob), alloc(team.van)]))  # the tree's share stays
    setup.bookings.cancel(made.id)  # stops counting
    checkup = book(setup, team.checkup, at(12), at(13), team.van)  # off the team's tree
    setup.bookings.delete(checkup.id)
    assert brief(watch(vera, team.team, start)) == [
        [("reload", "busy")],
        [("reload", "busy")],
        [("reload", "busy")],
    ]


def test_a_booking_the_user_stops_viewing_leaves_others_for_busy(
    setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team
) -> None:
    rules.refuse["booking.view"] = private_unless_involved
    made = book(setup, team.training, at(9), at(10), team.bob, booked_for="chris")
    start = now(setup)
    setup.bookings.update(made.id, BookingPatch(booking_type_id=team.checkup.id, fields={}))  # private: not hers
    setup.bookings.update(made.id, BookingPatch(booked_for="vera"))  # now she's in it
    assert brief(watch(vera, team.team, start)) == [
        [("other_removed", made.id), ("reload", "busy")],
        [("other", made.id), ("reload", "busy")],
    ]


def test_what_the_ops_dont_carry_reloads(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    start = now(setup)
    viewer = vera.live.open(team.team.id)  # as a stream does: before the changes
    setup.workspaces.update(team.team.id, WorkspacePatch(description="Ours"))
    shed = resource(setup, "Shed")
    place(setup, team.team, shed)
    setup.resources.update(shed.id, ResourcePatch(name="Big shed"))
    setup.resources.update(team.van.id, ResourcePatch(name="Van 2"))  # not on the team's tree: nothing
    setup.resources.update(team.van.id, ResourcePatch(user_id="dan"))  # whose it is changes who's in its bookings
    setup.resource_types.update(shed.resource_type_id, ResourceTypePatch(description="Sheds"))
    setup.booking_types.update(team.meeting.id, BookingTypePatch(color="#00ff00"))
    setup.booking_types.update(team.local.id, BookingTypePatch(color="#00ff00"))  # the lab's: may name `others`
    shut, opens = at(0, day=20), at(0, day=21)
    setup.blocked_periods.create(BlockedPeriodIn(workspace_id=team.team.id, name="Closed", start=shut, end=opens))
    setup.blocked_periods.create(BlockedPeriodIn(workspace_id=team.lab.id, name="Closed", start=shut, end=opens))  # no
    setup.calendars.create(CalendarIn(name="Office", time_zone="Europe/Berlin"))
    setup.workspaces.update(team.lab.id, WorkspacePatch(description="Theirs"))  # nothing
    setup.workspaces.update(team.lab.id, WorkspacePatch(name="Labs"))  # names `others`
    days = setup.quotas.create(
        QuotaIn(workspace_id=team.team.id, name="Days", booking_type_ids=[team.meeting.id], unit="days",
                per="resource", period="year")
    )  # fmt: skip
    # Balances follow; the reason names no quota or subject.
    setup.quota_grants.create(days.id, QuotaGrantIn(subject=str(shed.id), amount=Decimal(1), valid_from=DAY))
    setup.quota_allowances.create(days.id, QuotaAllowanceIn(subject=str(shed.id), amount=Decimal(2), valid_from=DAY))
    setup.quotas.create(
        QuotaIn(workspace_id=team.lab.id, name="Lab days", booking_type_ids=[team.local.id], unit="days",
                per="resource", period="year")
    )  # fmt: skip  # the lab's: nothing
    assert brief([found for _, found in vera.live.changes(viewer, start).items]) == [
        [("reload", "workspace")],
        [("reload", "resource_type")],  # the shed's own type: `resource()` makes one
        [("reload", "node")],
        [("reload", "resource")],
        [("reload", "resource")],
        [("reload", "resource_type")],
        [("reload", "booking_type")],
        [("reload", "booking_type")],
        [("reload", "blocked_period")],
        [("reload", "calendar")],
        [("reload", "workspace")],
        [("reload", "quota")],
        [("reload", "quota")],
        [("reload", "quota")],
    ]


def test_the_stream_follows_the_tree(setup: SchedulerSession, vera: SchedulerSession, rules: Rules, team: Team) -> None:
    """After the van joins the team's tree, the lab's bookings on it show; the first went by before."""
    rules.refuse["booking.view_private"] = always
    start = now(setup)
    viewer = vera.live.open(team.team.id)
    book(setup, team.training, at(9), at(10), team.van)
    place(setup, team.team, team.van)
    after = book(setup, team.training, at(11), at(12), team.van)
    sent = brief([found for _, found in vera.live.changes(viewer, start).items])
    assert sent == [[("reload", "node")], [("other", after.id)]]


def test_series_show_through_their_occurrences(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    start = now(setup)
    made = repeat(setup, team.meeting, week(1, 9), week(1, 10), team.room, rule="FREQ=WEEKLY;COUNT=2")
    assert brief(watch(vera, team.team, start)) == [[("booking", b.id)] for b in made.bookings]


def test_role_changes_reload_until_the_user_may_not_view_the_workspace(db: Database, team: Team) -> None:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as setup:
        presets = {role.preset: role for role in setup.roles.presets()}
        vera_in = RoleAssignmentIn(role_id=presets["viewer"].id, principal=Principal(kind="user", id="vera"))
        assignment = setup.role_assignments.create(vera_in.model_copy(update={"workspace_id": team.team.id}))
        start = now(setup)
        with Scheduler(db, Decided(), load_entry_points=False).session("acme", User(id="vera")) as vera:
            viewer = vera.live.open(team.team.id)
            setup.role_assignments.create(vera_in.model_copy(update={"workspace_id": team.lab.id}))
            first = vera.live.changes(viewer, start)
            assert brief([found for _, found in first.items]) == [[("reload", "role_assignment")]]
            setup.role_assignments.delete(assignment.id)
            book(setup, team.meeting, at(9), at(10), team.room)  # comes after the end
            rest = vera.live.changes(viewer, first.last_seq)
            assert brief([found for _, found in rest.items]) == ["forbidden"]
            assert rest.last_seq == now(setup) - 1  # the stream ended at the deletion


def test_the_workspaces_deletion_ends_the_stream(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    start = now(setup)
    viewer = vera.live.open(team.team.id)
    setup.workspaces.delete(team.lab.id)  # its bookings go without events of their own
    setup.workspaces.delete(team.team.id)
    assert brief([found for _, found in vera.live.changes(viewer, start).items]) == [[("reload", "workspace")], "gone"]


def test_opening_needs_the_workspace_and_workspace_view(vera: SchedulerSession, rules: Rules, team: Team) -> None:
    with pytest.raises(NotFound):
        vera.live.open(uuid.uuid4())
    rules.refuse["workspace.view"] = always
    with pytest.raises(Forbidden):
        vera.live.open(team.team.id)


def test_an_after_outside_the_log_has_expired(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    viewer = vera.live.open(team.team.id)
    with pytest.raises(EventsExpired):
        vera.live.changes(viewer, now(setup) + 1)
    assert vera.live.changes(viewer, now(setup)).items == []


def test_a_call_looks_at_up_to_limit_events(setup: SchedulerSession, vera: SchedulerSession, team: Team) -> None:
    start = now(setup)
    for hour in (9, 11, 13):
        book(setup, team.meeting, at(hour), at(hour + 1), team.room)
    viewer = vera.live.open(team.team.id)
    first = vera.live.changes(viewer, start, limit=2)
    assert ([seq for seq, _ in first.items], first.last_seq) == ([start + 1, start + 2], start + 2)
    rest = vera.live.changes(viewer, first.last_seq, limit=2)
    assert ([seq for seq, _ in rest.items], rest.last_seq) == ([start + 3], start + 3)


def test_the_timelines_last_seq_is_read_before_anything_else(
    db: Database, setup: SchedulerSession, vera: SchedulerSession, team: Team
) -> None:
    """A write that commits while the timeline reads shows in it, and its event comes after the timeline's
    `last_seq`: the client gets it again, and nothing is missed (M3 spec §6.1)."""
    start, end = at(0), at(0, day=7)
    assert vera.timeline(team.team.id, start=start, end=end).last_seq == now(setup)
    made: list[uuid.UUID] = []
    started: list[bool] = []

    def write_first(state: ORMExecuteState) -> None:
        if started or not state.is_select or Workspace not in {mapper.class_ for mapper in state.all_mappers}:
            return
        started.append(True)  # before the write, which runs through here too

        def another_request() -> None:
            made.append(book(setup, team.meeting, at(9), at(10), team.room).id)

        # another request's write commits meanwhile, on a thread of its own: not inside the timeline's read
        writer = threading.Thread(target=contextvars.Context().run, args=(another_request,))
        writer.start()
        writer.join(10)

    event.listen(OSSession, "do_orm_execute", write_first)
    try:
        timeline = vera.timeline(team.team.id, start=start, end=end)
    finally:
        event.remove(OSSession, "do_orm_execute", write_first)
    assert [b.id for b in timeline.bookings] == made
    assert timeline.last_seq == now(setup) - 1
