"""The stream agrees with the timeline (M3 spec §6.1–6.3; Review Focus 3). For random bookings, changes and viewers:
the ops sent after a timeline's `last_seq`, applied as the client applies them, give the timeline read afterwards,
unless one of them was `reload`. Without a reload, everything the ops don't carry (`busy`, the tree, the types, …)
must not have changed.

Each example works in a tenant of its own on the test's database. The viewers get what the ready-made model, `decide()`,
answers from their roles: Vera views the team; Bob, whose row is on both trees, is a member of the team and views the
lab; Otto owns the tenant. Carol and Hank are members of the team: Bob's row names Carol as its manager, and Carol's the
group `leads`, which Hank is in, so they approve the first stage of Leave requests (M8 part B plan, decision 21).
"""

import itertools
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import TypeVar

from hypothesis import HealthCheck, event, given, settings
from hypothesis import strategies as st

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import SchedulerError
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    ApprovalStageIn,
    BookingIn,
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    FieldApprovers,
    LiveBookingOp,
    LiveBookingRemovedOp,
    LiveOp,
    LiveOtherOp,
    LiveOtherRemovedOp,
    LivePrivateOp,
    LivePrivateRemovedOp,
    OtherBookingTypeOut,
    OtherWorkspaceOut,
    PermissionApprovers,
    Principal,
    PrivateBookingOut,
    ResourceOut,
    RoleAssignmentIn,
    TimelineOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, booking_type, place, resource, resource_type, workspace
from .rules import Decided

AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT, private=True)
TOPIC = FieldDef(key="topic", label="Topic", type=FieldType.TEXT, private=True)
MANAGER = FieldDef(key="manager", label="Manager", type=FieldType.PRINCIPALS)
STAGES = [
    ApprovalStageIn(key="lead", label="Lead", approvers=FieldApprovers(field="manager")),
    ApprovalStageIn(key="hr", label="HR", approvers=PermissionApprovers(permission="booking.approve")),
]
PRIVATE_KEYS = {"Meeting": "agenda", "Training": "topic"}
WINDOW = (at(0), at(0, day=1))
VIEWERS = ("vera", "bob", "otto", "carol", "hank")
GROUPS = {"hank": ("leads",)}
TYPES = {"team": ("Meeting", "Sick", "Leave"), "lab": ("Training", "Checkup", "Local", "Shared")}
TREES = {"team": ("Bob", "Carol", "Room"), "lab": ("Bob", "Carol", "Van")}
PEOPLE = ("bob", "carol", "vera")
TENANTS = itertools.count()


@dataclass
class World:
    tenant: str
    workspaces: dict[str, WorkspaceOut]
    rows: dict[str, ResourceOut]
    types: dict[str, BookingTypeOut]
    made: list[uuid.UUID] = field(default_factory=list[uuid.UUID])


def build(s: SchedulerSession) -> World:
    team, lab = workspace(s, "Team"), workspace(s, "Lab")
    person = resource_type(s, "Person", field_defs=[MANAGER])
    rows = {
        "Bob": resource(s, "Bob", type_=person, user_id="bob", fields={"manager": [{"kind": "user", "id": "carol"}]}),
        "Carol": resource(
            s, "Carol", type_=person, user_id="carol", fields={"manager": [{"kind": "group", "id": "leads"}]}
        ),
        "Room": resource(s, "Room", type_=person),
        "Van": resource(s, "Van", type_=person),
    }
    for ws, names in ((team, TREES["team"]), (lab, TREES["lab"])):
        for name in names:
            place(s, ws, rows[name])
    warn = OnConflict.WARN  # the test's bookings may overlap
    types = {
        "Meeting": booking_type(s, team, "Meeting", field_defs=[AGENDA], on_conflict=warn),
        "Sick": booking_type(
            s,
            team,
            "Sick",
            blocks=Blocks.EVERYWHERE,
            privacy="private",
            private_label="Absent",
            approval="required",
            on_conflict=warn,
        ),
        "Training": booking_type(
            s, lab, "Training", blocks=Blocks.EVERYWHERE, approval="required", field_defs=[TOPIC], on_conflict=warn
        ),
        "Leave": booking_type(
            s, team, "Leave", blocks=Blocks.EVERYWHERE, approval="required", approval_stages=STAGES, on_conflict=warn
        ),
        "Checkup": booking_type(s, lab, "Checkup", blocks=Blocks.EVERYWHERE, privacy="private", on_conflict=warn),
        "Local": booking_type(s, lab, "Local", blocks=Blocks.WORKSPACE, on_conflict=warn),
        "Shared": booking_type(s, lab, "Shared", blocks=Blocks.SHARED, on_conflict=warn),
    }
    presets = {role.preset: role for role in s.roles.presets()}
    given = (("vera", "viewer", team), ("bob", "member", team), ("bob", "viewer", lab))
    for user, preset, ws in (*given, ("carol", "member", team), ("hank", "member", team)):
        principal = Principal(kind="user", id=user)
        s.role_assignments.create(RoleAssignmentIn(role_id=presets[preset].id, principal=principal, workspace_id=ws.id))
    owner = RoleAssignmentIn(role_id=presets["owner"].id, principal=Principal(kind="user", id="otto"))
    s.role_assignments.create(owner)
    return World(s.tenant_id, {"team": team, "lab": lab}, rows, types)


# --- what happens ---------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Create:
    ws: str
    kind: int
    rows: frozenset[int]
    slot: int  # 0–3 inside the window, 4 the day after
    booked_for: str | None
    filled: bool


@dataclass(frozen=True)
class Change:
    target: int
    what: str
    value: int


CREATES = st.builds(
    Create,
    ws=st.sampled_from(["team", "lab"]),
    kind=st.integers(0, 3),
    rows=st.frozensets(st.integers(0, 2), min_size=1),
    slot=st.integers(0, 4),
    booked_for=st.none() | st.sampled_from(PEOPLE),
    filled=st.booleans(),
)
WHAT = ["times", "rows", "type", "booked_for", "fields", "description", "approve", "decline", "cancel", "delete"]
CHANGES = st.builds(Change, target=st.integers(0, 9), what=st.sampled_from(WHAT), value=st.integers(0, 7))
STEPS = st.lists(CREATES | CHANGES, min_size=1, max_size=5)


def times(slot: int) -> tuple[datetime, datetime]:
    day, hour = (1, 9) if slot == 4 else (0, 9 + 3 * slot)
    return at(hour, day=day), at(hour + 2, day=day)


def run(s: SchedulerSession, world: World, step: Create | Change) -> None:
    """One step, as the setup user; one a rule refuses changes nothing."""
    try:
        if isinstance(step, Create):
            name = TYPES[step.ws][step.kind % len(TYPES[step.ws])]
            rows = [alloc(world.rows[TREES[step.ws][i]]) for i in sorted(step.rows)]
            key = PRIVATE_KEYS.get(name)
            fields = {key: "secret"} if key and step.filled else {}
            start, end = times(step.slot)
            made = s.bookings.create(
                BookingIn(
                    booking_type_id=world.types[name].id,
                    resources=rows,
                    booked_for=step.booked_for,
                    fields=fields,
                    start=start,
                    end=end,
                )
            )
            world.made.append(made.id)
            return
        if not world.made:
            return
        id = world.made[step.target % len(world.made)]
        booking = s.bookings.get(id)
        ws = "team" if booking.workspace_id == world.workspaces["team"].id else "lab"
        match step.what:
            case "times":
                start, end = times(step.value % 5)
                s.bookings.update(id, BookingPatch(start=start, end=end))
            case "rows":
                chosen = [TREES[ws][i] for i in range(3) if (step.value % 7 + 1) >> i & 1]
                s.bookings.update(id, BookingPatch(resources=[alloc(world.rows[name]) for name in chosen]))
            case "type":
                name = TYPES[ws][step.value % len(TYPES[ws])]
                s.bookings.update(id, BookingPatch(booking_type_id=world.types[name].id, fields={}))
            case "booked_for":
                s.bookings.update(id, BookingPatch(booked_for=PEOPLE[step.value % len(PEOPLE)]))
            case "fields":
                type_name = next(n for n, t in world.types.items() if t.id == booking.booking_type_id)
                if key := PRIVATE_KEYS.get(type_name):
                    s.bookings.update(id, BookingPatch(fields={key: f"secret {step.value}"}))
            case "description":
                s.bookings.update(id, BookingPatch(description=f"note {step.value}"))
            case "approve":
                s.bookings.approve(id)
            case "decline":
                s.bookings.decline(id)
            case "cancel":
                s.bookings.cancel(id)
            case _:
                s.bookings.delete(id)
    except SchedulerError:
        pass


# --- the client -----------------------------------------------------------------------------------------------------


@dataclass
class Client:
    """What `core` holds of a timeline, and how it applies the ops (M3 spec §6.2)."""

    bookings: dict[uuid.UUID, BookingOut]
    allowed: dict[uuid.UUID, list[str]]
    private: dict[uuid.UUID, PrivateBookingOut]
    others: dict[uuid.UUID, BookingOut]
    types: dict[uuid.UUID, OtherBookingTypeOut]
    workspaces: dict[uuid.UUID, OtherWorkspaceOut]
    reloaded: bool = False
    applied: int = 0

    @classmethod
    def of(cls, t: TimelineOut) -> "Client":
        return cls(
            bookings={b.id: b for b in t.bookings},
            allowed={id: list(names) for id, names in t.allowed.items()},
            private={p.id: p for p in t.private_bookings},
            others={b.id: b for b in t.others},
            types={o.id: o for o in t.other_booking_types},
            workspaces={w.id: w for w in t.other_workspaces},
        )

    def apply(self, op: LiveOp) -> None:
        self.applied += 1
        if isinstance(op, LiveBookingOp):
            held = self.bookings.get(op.booking.id)
            if held is None or held.version <= op.booking.version:
                self.bookings[op.booking.id] = op.booking
                self.allowed[op.booking.id] = list(op.allowed)
        elif isinstance(op, LiveBookingRemovedOp):
            self.bookings.pop(op.id, None)
            self.allowed.pop(op.id, None)
        elif isinstance(op, LivePrivateOp):
            self.private[op.block.id] = op.block
        elif isinstance(op, LivePrivateRemovedOp):
            self.private.pop(op.id, None)
        elif isinstance(op, LiveOtherOp):
            held = self.others.get(op.booking.id)
            if held is None or held.version <= op.booking.version:
                self.others[op.booking.id] = op.booking
            self.types[op.booking_type.id] = op.booking_type
            self.workspaces[op.workspace.id] = op.workspace
        elif isinstance(op, LiveOtherRemovedOp):
            self.others.pop(op.id, None)
        else:  # reload
            self.reloaded = True


Drawn = TypeVar("Drawn", BookingOut, PrivateBookingOut)


def shown(held: dict[uuid.UUID, Drawn]) -> dict[uuid.UUID, Drawn]:
    """What the client draws of what it holds: what overlaps the window it loaded."""
    return {id: item for id, item in held.items() if item.start < WINDOW[1] and item.end > WINDOW[0]}


UNCARRIED = ("workspace", "nodes", "resources", "resource_types", "booking_types", "busy", "non_working",
             "blocked_periods", "actions")  # fmt: skip


@settings(
    max_examples=40,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow],
)
@given(first=st.lists(CREATES, max_size=4), steps=STEPS)
def test_the_ops_after_a_timeline_give_the_timeline_read_afterwards(
    db: Database, first: list[Create], steps: list[Create | Change]
) -> None:
    tenant = f"live-{next(TENANTS)}"
    hooks = Decided()
    with Scheduler(db, load_entry_points=False).session(tenant, User(id="setup")) as setup:
        world = build(setup)
        for step in first:
            run(setup, world, step)
        team = world.workspaces["team"].id
        viewers = Scheduler(db, hooks, load_entry_points=False)
        watching = {}
        for user in VIEWERS:
            with viewers.session(tenant, User(id=user, groups=GROUPS.get(user, ()))) as viewer:
                timeline = viewer.timeline(team, start=WINDOW[0], end=WINDOW[1])
                watching[user] = (timeline, viewer.live.open(team))
        for step in steps:
            run(setup, world, step)
        for user in VIEWERS:
            before, state = watching[user]
            client = Client.of(before)
            with viewers.session(tenant, User(id=user, groups=GROUPS.get(user, ()))) as viewer:
                seq = before.last_seq
                while True:
                    batch = viewer.live.changes(state, seq)
                    for _, found in batch.items:
                        assert not isinstance(found, str), (user, found)
                        for op in found:
                            client.apply(op)
                    if batch.last_seq == seq:
                        break
                    seq = batch.last_seq
                after = viewer.timeline(team, start=WINDOW[0], end=WINDOW[1])
            if client.reloaded:
                event("reloaded")
                continue
            event("compared" if client.applied else "compared, nothing sent")
            for name in UNCARRIED:
                assert getattr(after, name) == getattr(before, name), (user, name)
            assert shown(client.bookings) == {b.id: b for b in after.bookings}, user
            assert {id: client.allowed[id] for id in shown(client.bookings)} == after.allowed, user
            assert shown(client.private) == {p.id: p for p in after.private_bookings}, user
            others = shown(client.others)
            assert others == {b.id: b for b in after.others}, user
            used = sorted({b.booking_type_id for b in others.values()})
            assert used == sorted(t.id for t in after.other_booking_types), user
            assert [client.types[t.id] for t in after.other_booking_types] == after.other_booking_types, user
            assert [client.workspaces[w.id] for w in after.other_workspaces] == after.other_workspaces, user
