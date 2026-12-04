"""A clinic for the privacy tests (M3 part B): people with private salaries, a private type, public types with a
private field, and users in each preset role, whose checks `decide()` answers."""

from collections.abc import Callable, Generator
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.hooks import User
from open_scheduler.schemas import BookingTypeOut, ResourceOut, RoleOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import booking_type, place, resource, resource_type, workspace
from .test_decide_flows import DecideHooks, give

NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True)
AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT, private=True)
PUBLIC_AGENDA = FieldDef(key="agenda", label="Agenda", type=FieldType.TEXT)
ROOM = FieldDef(key="room", label="Room", type=FieldType.TEXT)
SALARY = FieldDef(key="salary", label="Salary", type=FieldType.NUMBER, private=True)
TEAM = FieldDef(key="team", label="Team", type=FieldType.TEXT)
Users = Callable[[str], SchedulerSession]


@dataclass
class Clinic:
    ws: WorkspaceOut
    alice: ResourceOut
    bob: ResourceOut
    chris: ResourceOut
    paula: ResourceOut
    sick: BookingTypeOut  # private, labelled "Absent", needs approval, with a private note
    meeting: BookingTypeOut  # public, with a private agenda and a public room
    workshop: BookingTypeOut  # public, with a private agenda and a public room, like a meeting
    event: BookingTypeOut  # public, with a public agenda and a public room
    leave: BookingTypeOut  # public, needs approval, no fields
    presets: dict[str, RoleOut]


@contextmanager
def hookless(db: Database) -> Generator[SchedulerSession]:
    """A session without hooks, where everything is allowed: how a host's setup code works."""
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@contextmanager
def decided(db: Database) -> Generator[Users]:
    """Sessions of named users, whose checks `decide()` answers."""
    scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", User(id=name)))


def open_clinic(setup: SchedulerSession) -> Clinic:
    """Alice owns the tenant. In the workspace, Bob and Chris are members, Dana a viewer, Paula a planner and Frank an
    admin. Alice, Bob, Chris and Paula have rows, with private salaries."""
    presets = {str(r.preset): setup.roles.get(r.id) for r in setup.roles.presets()}  # as a role reads
    ws = workspace(setup, "Team")
    person = resource_type(setup, "Person", field_defs=[SALARY, TEAM])
    rows = {
        name: resource(setup, name.title(), type_=person, user_id=name, fields={"salary": 100, "team": "A"})
        for name in ("alice", "bob", "chris", "paula")
    }
    for row in rows.values():
        place(setup, ws, row)
    sick = booking_type(
        setup, ws, "Sick leave", privacy="private", private_label="Absent", approval="required", field_defs=[NOTE]
    )
    meeting = booking_type(setup, ws, "Meeting", field_defs=[AGENDA, ROOM])
    workshop = booking_type(setup, ws, "Workshop", field_defs=[AGENDA, ROOM])
    event = booking_type(setup, ws, "Event", field_defs=[PUBLIC_AGENDA, ROOM])
    leave = booking_type(setup, ws, "Leave", approval="required")
    give(setup, presets["owner"], "alice")
    for user, preset in (
        ("bob", "member"),
        ("chris", "member"),
        ("dana", "viewer"),
        ("paula", "planner"),
        ("frank", "admin"),
    ):
        give(setup, presets[preset], user, ws)
    return Clinic(
        ws, rows["alice"], rows["bob"], rows["chris"], rows["paula"], sick, meeting, workshop, event, leave, presets
    )
