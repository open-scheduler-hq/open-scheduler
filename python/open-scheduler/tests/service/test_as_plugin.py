"""A plugin's route writes for its user as the plugin, after one of its own actions was allowed (M10 spec §3.3)."""

from collections.abc import Iterator
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.engine import OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.engine.types import Blocks
from open_scheduler.errors import Conflict, Forbidden
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.plugins import Action, EventHandler, Handling, Permission, hookimpl
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    BookingTypeIn,
    BookingTypeOut,
    NodeIn,
    Principal,
    ResourceOut,
    ResourcePatch,
    RoleAssignmentIn,
    RoleIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.plugin_jobs import queue_handlers
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job

from ..plugins.notes import NOTES
from .build import place, resource, resource_type, workspace
from .targeted import Recording

SETUP, MIA, NED = User(id="setup"), User(id="mia"), User(id="ned")
SECRET = FieldDef(key="badge", label="Badge", type=FieldType.TEXT, private=True)


def _ignore(handling: Handling) -> None:
    del handling


class Keeper:
    """The permission and action `keeper.tag`, and a handler of resource events."""

    OPEN_SCHEDULER_NAME = "keeper"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [Permission("keeper.tag")]

    @hookimpl
    def actions(self) -> list[Action]:
        return [Action("keeper.tag", lambda check: "keeper.tag" in check.permissions)]

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("keeper.catch_up", _ignore, events=("resource.*",))]


class Other:
    OPEN_SCHEDULER_NAME = "other"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [EventHandler("other.all", _ignore, events=("resource.*",))]


KEEPER, OTHER = Keeper(), Other()
PLUGINS: list[object] = [KEEPER, OTHER, NOTES]


class Lab:
    def __init__(self, ws: WorkspaceOut, res: ResourceOut, more: list[ResourceOut]) -> None:
        self.ws, self.res, self.more = ws, res, more


@pytest.fixture
def lab(db: Database) -> Lab:
    """A resource with a private field, two more, and Mia: `keeper.tag` tenant-wide and the admin preset in a
    workspace (so nodes are hers to write, resources not)."""
    with Scheduler(db, plugins=PLUGINS, load_entry_points=False).session("acme", SETUP) as s:
        kind = resource_type(s, "Badge holder", field_defs=[SECRET])
        res = resource(s, "R", type_=kind, fields={"badge": "B-1"})
        more = [resource(s, "S"), resource(s, "T")]
        ws = workspace(s)
        tagger = s.roles.create(RoleIn(name="Tagger", permissions=["keeper.tag"]))
        admin = {str(r.preset): r for r in s.roles.presets()}["admin"]
        s.role_assignments.create(RoleAssignmentIn(role_id=tagger.id, principal=Principal(kind="user", id="mia")))
        s.role_assignments.create(
            RoleAssignmentIn(role_id=admin.id, principal=Principal(kind="user", id="mia"), workspace_id=ws.id)
        )
    return Lab(ws, res, more)


def session(
    db: Database, user: User = MIA, *, plugin: str | None = "keeper", host: Recording | None = None
) -> Iterator[SchedulerSession]:
    scheduler = Scheduler(db, host or Recording(), plugins=PLUGINS, load_entry_points=False)
    with scheduler.session("acme", user, plugin=plugin) as s:
        yield s


def open_session(db: Database, user: User = MIA, **kw: Any) -> SchedulerSession:
    return next(session(db, user, **kw))


def logged(db: Database) -> list[Event]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event).order_by(Event.seq)))


def names(db: Database) -> dict[str, str]:
    with Scheduler(db, load_entry_points=False).session("acme", SETUP) as s:
        return {r.name: r.name for r in s.resources.list().items}


def jobs_of(db: Database, kind: str) -> list[Job]:
    with db.session("any") as s:  # a system table
        return list(s.scalars(select(Job).where(Job.kind == kind)))


def test_as_plugin_writes_what_the_user_may_not(db: Database, lab: Lab) -> None:
    s = open_session(db)
    with pytest.raises(Forbidden, match=r"^resource\.write"):
        s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    before = len(logged(db))
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    [made] = logged(db)[before:]
    assert (made.type, made.actor, made.via) == ("resource.updated", "mia", "keeper")
    assert "Tagged" in names(db)


def test_as_plugin_reads_in_a_read_what_the_user_may_not(db: Database, lab: Lab) -> None:
    """A route that only reads needs no write for it, which on SQLite would wait for everybody else's."""
    s = open_session(db)
    assert "badge" not in s.resources.get(lab.res.id).fields
    with s.read():
        with pytest.raises(RuntimeError, match="own actions"), s.as_plugin():
            pass
        s.authorize("keeper.tag")
        with s.as_plugin():
            assert s.resources.get(lab.res.id).fields["badge"] == "B-1"
        assert "badge" not in s.resources.get(lab.res.id).fields  # the user's own checks again
        with pytest.raises(RuntimeError, match="write can't start inside a read"), s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    assert "Tagged" not in names(db)


def test_as_plugin_refuses_outside_an_operation(db: Database, lab: Lab) -> None:
    s = open_session(db)
    s.authorize("keeper.tag")
    with pytest.raises(RuntimeError, match=r"inside this session's read\(\) or write\(\)"), s.as_plugin():
        s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    assert "Tagged" not in names(db)


def test_as_plugin_in_a_read_refuses_after_a_refused_authorize(db: Database, lab: Lab) -> None:
    s = open_session(db, NED)
    with s.read():
        with pytest.raises(Forbidden):
            s.authorize("keeper.tag")
        with pytest.raises(RuntimeError, match="follows an allowed"), s.as_plugin():
            s.resources.get(lab.res.id)
    mia = open_session(db)
    with mia.read():
        mia.authorize("keeper.tag")
    with mia.read(), pytest.raises(RuntimeError, match="follows an allowed"), mia.as_plugin():  # another read's
        mia.resources.get(lab.res.id)


def test_as_plugin_refuses_before_the_plugins_authorize(db: Database, lab: Lab) -> None:
    s = open_session(db)
    with s.write(), pytest.raises(RuntimeError, match="follows an allowed"), s.as_plugin():
        s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    assert "Tagged" not in names(db)


def test_as_plugin_refuses_after_a_refused_authorize(db: Database, lab: Lab) -> None:
    s = open_session(db, NED)
    with s.write():
        with pytest.raises(Forbidden):
            s.authorize("keeper.tag")
        with pytest.raises(RuntimeError), s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="Tagged"))
    assert "Tagged" not in names(db)


def test_as_plugin_refuses_after_another_plugins_action(db: Database, lab: Lab) -> None:
    s = open_session(db, host=Recording(lambda check: True))
    with s.write():
        s.authorize("notes.add")
        with pytest.raises(RuntimeError), s.as_plugin():
            pass


def test_as_plugin_refuses_nested(db: Database, lab: Lab) -> None:
    s = open_session(db)
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin(), pytest.raises(RuntimeError, match="nest"), s.as_plugin():
            pass


def test_as_plugin_refuses_on_a_session_without_plugin(db: Database, lab: Lab) -> None:
    s = open_session(db, plugin=None)
    with s.write():
        s.authorize("keeper.tag")
        with pytest.raises(RuntimeError, match="plugin's route"), s.as_plugin():
            pass


def test_a_second_write_needs_its_own_authorize(db: Database, lab: Lab) -> None:
    s = open_session(db)
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="Once"))
    with s.write(), pytest.raises(RuntimeError), s.as_plugin():
        pass
    with s.read():
        s.authorize("keeper.tag")
    with s.write(), pytest.raises(RuntimeError), s.as_plugin():
        pass


def test_scheduler_session_refuses_an_unknown_plugin(db: Database) -> None:
    with pytest.raises(ValueError, match="nope"):
        open_session(db, plugin="nope")


def test_as_plugin_leaves_no_answer_behind(db: Database, lab: Lab) -> None:
    s = open_session(db)
    with s.write():
        s.authorize("keeper.tag")
        assert "badge" not in s.resources.get(lab.res.id).fields  # refused, and the refusal is kept
        with s.as_plugin():
            assert s.resources.get(lab.res.id).fields == {"badge": "B-1"}  # checked as the plugin
        assert "badge" not in s.resources.get(lab.res.id).fields  # and nothing of it after


def test_a_block_that_raises_leaves_nothing(db: Database, lab: Lab) -> None:
    s = open_session(db)
    before = len(logged(db))
    with s.write():
        s.authorize("keeper.tag")
        with suppress(ValueError), s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="Gone"))
            raise ValueError("no")
        s.nodes.create(lab.ws.id, NodeIn(label="Group"))
    made = logged(db)[before:]
    assert [(e.type, e.via) for e in made] == [("node.created", None)]
    assert "Gone" not in names(db)


def test_via_is_kept_in_joined_calls_and_rewound_with_savepoints(db: Database, lab: Lab) -> None:
    s = open_session(db)
    first, second = lab.more
    before = len(logged(db))
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="A"))
            with suppress(ValueError), s.savepoint():
                s.resources.update(first.id, ResourcePatch(name="B"))
                raise ValueError("no")
            s.resources.update(second.id, ResourcePatch(name="C"))
        s.nodes.create(lab.ws.id, NodeIn(label="Group"))
    made = [(e.type, e.subject_id, e.via) for e in logged(db)[before:]]
    assert made == [
        ("resource.updated", lab.res.id, "keeper"),
        ("resource.updated", second.id, "keeper"),
        ("node.created", made[2][1], None),
    ]


def counts(db: Database) -> tuple[int, int]:
    return len(jobs_of(db, "keeper.catch_up")), len(jobs_of(db, "other.all"))


def test_handlers_skip_their_plugins_via_events(db: Database, lab: Lab) -> None:
    s = open_session(db)
    keeper, other = counts(db)  # the fixture's writes queued theirs
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="A"))
            s.resources.update(lab.more[0].id, ResourcePatch(name="B"))
    assert counts(db) == (keeper, other + 2)
    with Scheduler(db, plugins=PLUGINS, load_entry_points=False).session("acme", SETUP) as setup:
        setup.resources.update(lab.res.id, ResourcePatch(name="Plain"))
    assert counts(db) == (keeper + 1, other + 3)


def test_jobs_and_handlers_still_skip_their_own_actor(db: Database, lab: Lab) -> None:
    scheduler = Scheduler(db, plugins=PLUGINS, load_entry_points=False)
    with scheduler.session("acme", SETUP) as setup:
        setup.resources.update(lab.res.id, ResourcePatch(name="Plain"))
    [row] = [e for e in logged(db) if e.type == "resource.updated"]
    with scheduler.session("acme", SETUP) as setup, setup.write(dry_run=True) as s:
        found = s.get(Event, row.id)
        assert found is not None
        now = datetime(2026, 12, 1, tzinfo=UTC)
        queued = queue_handlers(s, [found], "plugin:keeper", now, scheduler.plugins.handlers)
        kinds = [j.kind for j in s.new if isinstance(j, Job)]
    assert (queued, kinds) == (1, ["other.all"])


def test_answers_inside_the_block_are_the_plugins(db: Database, lab: Lab) -> None:
    """The host is never asked inside the block, as for a plugin's job (M4 spec §4.1)."""
    asked: list[str] = []

    def host_answer(check: AuthCheck) -> bool:
        asked.append(check.action)
        return check.action == "keeper.tag" or check.action.startswith("workspace.view")

    s = open_session(db, host=Recording(host_answer))
    with s.write():
        s.authorize("keeper.tag")
        asked.clear()
        with s.as_plugin():
            s.resources.update(lab.res.id, ResourcePatch(name="A"))
    assert asked == []


# --- saving over a conflict (M10 spec §3.3) --------------------------------------------------------------------------


def _strict_and_soft(db: Database, lab: Lab) -> tuple[BookingTypeOut, BookingTypeOut]:
    with Scheduler(db, plugins=PLUGINS, load_entry_points=False).session("acme", SETUP) as s:
        strict = s.booking_types.create(BookingTypeIn(workspace_id=lab.ws.id, name="Loan"))
        soft = s.booking_types.create(
            BookingTypeIn(workspace_id=lab.ws.id, name="Repair", blocks=Blocks.EVERYWHERE, on_conflict=OnConflict.WARN)
        )
        place(s, lab.ws, lab.res)
    return strict, soft


def _booking(kind: BookingTypeOut, lab: Lab, **more: Any) -> BookingIn:
    start = datetime(2027, 3, 1, 9, tzinfo=UTC)
    used = [AllocationIn(resource_id=lab.res.id)]
    return BookingIn(booking_type_id=kind.id, start=start, end=start + timedelta(hours=2), resources=used, **more)


def test_as_plugin_with_override_saves_over_a_conflict(db: Database, lab: Lab) -> None:
    strict, soft = _strict_and_soft(db, lab)
    s = open_session(db)
    loan = s.bookings.create(_booking(strict, lab))
    with s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            made = s.bookings.create(_booking(soft, lab, override_rules=True))
    assert [(w.code, w.overridden) for w in made.warnings] == [("booking.conflict", True)]
    assert [e.overridden for e in logged(db) if e.subject_id == made.id] == [["booking.conflict"]]
    # The booking underneath can still be changed and cancelled.
    assert s.bookings.update(loan.id, BookingPatch(description="Handle with care")).description == "Handle with care"
    assert s.bookings.cancel(loan.id).status == "cancelled"


def test_as_plugin_without_override_doesnt_save_over_a_conflict(db: Database, lab: Lab) -> None:
    strict, soft = _strict_and_soft(db, lab)
    s = open_session(db)
    s.bookings.create(_booking(strict, lab))
    with pytest.raises(Conflict), s.write():
        s.authorize("keeper.tag")
        with s.as_plugin():
            s.bookings.create(_booking(soft, lab))


def test_nobody_else_saves_over_a_conflict_with_override(db: Database, lab: Lab) -> None:
    strict, soft = _strict_and_soft(db, lab)
    s = open_session(db)  # Mia holds the workspace's admin preset, with `booking.override_rules`
    s.bookings.create(_booking(strict, lab))
    with pytest.raises(Conflict):
        s.bookings.create(_booking(soft, lab, override_rules=True))
