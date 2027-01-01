"""A plugin's own changes in the event log (M12 spec §4.7): what `event_kinds()` declares, `session.announce()` adds to
the log in the plugin's own write, and everything that reads the log shows only where the kind's `sees` says so: the
log's pages, the live stream as it happens and while it catches up. Webhooks and other plugins' handlers, which have no
viewer, go by `private`. Once the plugin is gone, its events show to nobody and stop nothing."""

import asyncio
import contextlib
import json
import logging
import re
import threading
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import aclosing
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event as sqlalchemy_event
from sqlalchemy import func, select, text, update
from sqlalchemy.exc import InvalidRequestError, SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.errors import EventsExpired, NotFound, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.plugins import (
    EventHandler,
    EventKind,
    Handling,
    NoticeContext,
    NoticeDraft,
    NoticeKind,
    PluginError,
    Plugins,
    hookimpl,
)
from open_scheduler.schemas import (
    EVENT_ACTIONS,
    EventOut,
    LiveOps,
    LivePluginOp,
    LiveReloadOp,
    Principal,
    RoleAssignmentIn,
    WebhookIn,
    WebhookPatch,
    WorkspaceOut,
    WorkspacePatch,
)
from open_scheduler.service import JobsRun, Scheduler, SchedulerSession
from open_scheduler.service import live as live_module
from open_scheduler.service.live import Ending
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, Workspace

from ..service.build import workspace
from ..service.receivers import Receiver
from ..service.rules import Decided

CHANGED = "plans.plan_changed"
NOTED = "plans.noted"
OPEN = uuid.UUID(int=1)
SECRET = uuid.UUID(int=2)
WAIT = 10.0  # seconds: a stream that hangs fails its test instead of blocking the run


@dataclass(frozen=True)
class Asked:
    """One question to `sees`."""

    user: str
    permissions: frozenset[str]
    subject: uuid.UUID
    data: dict[str, Any]


@dataclass
class Plans:
    """A plugin with plans: everyone may hear of `OPEN`, only those in `members` of any other one. `sees` may be made to
    answer otherwise."""

    OPEN_SCHEDULER_NAME = "plans"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    members: set[str] = field(default_factory=set[str])
    asked: list[Asked] = field(default_factory=list[Asked])
    instead: Callable[[Session, uuid.UUID], object] | None = None

    def sees(
        self, read: Session, user: User, permissions: frozenset[str], subject: uuid.UUID, data: Mapping[str, Any]
    ) -> bool:
        self.asked.append(Asked(user.id, permissions, subject, dict(data)))
        if self.instead is not None:
            return self.instead(read, subject)  # pyright: ignore[reportReturnType]
        return subject == OPEN or user.id in self.members

    @hookimpl
    def event_kinds(self) -> list[EventKind]:
        return [EventKind(CHANGED, self.sees), EventKind(NOTED, self.sees)]


class Ear:
    """Another plugin that hears the plans' events, one handler with the private ones and one without, and has a kind
    of notice for every event."""

    OPEN_SCHEDULER_NAME = "ear"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, *events: str) -> None:
        self.events = events
        self.heard: list[tuple[str, EventOut]] = []
        self.noticed: list[tuple[str, list[str]]] = []  # the event's type, its write's types

    def _hear(self, handler: str) -> Callable[[Handling], None]:
        return lambda handling: self.heard.append((handler, handling.event))

    def _make(self, context: NoticeContext) -> list[NoticeDraft]:
        self.noticed.append((context.event.type, [event.type for event in context.write]))
        return []

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [
            EventHandler("ear.public", self._hear("public"), events=self.events),
            EventHandler("ear.private", self._hear("private"), events=self.events, include_private=True),
        ]

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("ear.any", events=("*",), make=self._make)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {"ear.any.title": "Something happened"}}


class Known(Decided):
    """A host that knows everyone, so notices are on."""

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id)


class SignedIn(Decided):
    def get_current_user(self, request: Request) -> User | None:
        return User(id="vera")


@pytest.fixture
def plans() -> Plans:
    return Plans()


def scheduler_with(db: Database, *plugins: object, **options: Any) -> Scheduler:
    return Scheduler(db, Decided(), plugins=plugins, load_entry_points=False, schedules=False, **options)


@pytest.fixture
def scheduler(db: Database, plans: Plans) -> Scheduler:
    return scheduler_with(db, plans)


@pytest.fixture
def setup(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    """Who may do anything, and hears of restricted plans only as a member, as everyone."""
    with scheduler.session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def team(setup: SchedulerSession) -> WorkspaceOut:
    """A workspace Vera and Max may view."""
    team = workspace(setup, "Team")
    let_view(setup, team, "vera", "max")
    return team


def let_view(setup: SchedulerSession, where: WorkspaceOut, *users: str) -> None:
    viewer = next(role for role in setup.roles.presets() if role.preset == "viewer")
    for user in users:
        principal = Principal(kind="user", id=user)
        setup.role_assignments.create(RoleAssignmentIn(role_id=viewer.id, principal=principal, workspace_id=where.id))


def announce(
    s: SchedulerSession,
    where: WorkspaceOut,
    plan: uuid.UUID = OPEN,
    *,
    name: str = CHANGED,
    private: bool = False,
    **data: str | int | bool | None,
) -> None:
    with s.write():
        s.announce(name, where.id, plan, data, private=private)


def last(s: SchedulerSession) -> int:
    return s.events.list().last_seq


def listed(s: SchedulerSession, after: int) -> list[uuid.UUID]:
    """The subjects of the plans' events the log shows the user."""
    return [event.subject_id for event in s.events.list(after=after).items if event.subject_kind == "plans"]


def heard(scheduler: Scheduler, user: str, where: WorkspaceOut, after: int, *, tenant: str = "acme") -> list[Any]:
    """What the user's stream of the workspace sends for the events after `after`, both ways it reads them: catching up
    on the log, and from the feed. They must say the same."""
    with scheduler.session(tenant, User(id=user)) as s:
        caught_up = s.live.changes(s.live.open(where.id), after).items
        with s.read() as read:
            rows = list(read.scalars(select(Event).where(Event.seq > after).order_by(Event.seq)))
            read.expunge_all()
        followed = s.live.look_at(s.live.open(where.id), rows, after).items
    assert caught_up == followed
    return [change for _, change in caught_up]


def plans_heard(
    scheduler: Scheduler, user: str, where: WorkspaceOut, after: int, *, tenant: str = "acme"
) -> list[uuid.UUID]:
    sent: list[list[Any] | Ending] = heard(scheduler, user, where, after, tenant=tenant)
    return [op.subject_id for ops in sent if not isinstance(ops, str) for op in ops if isinstance(op, LivePluginOp)]


# --- declaring ------------------------------------------------------------------------------------------------------


def _sees(read: Session, user: User, permissions: frozenset[str], subject: uuid.UUID, data: Mapping[str, Any]) -> bool:
    return True


def load(name: str, *kinds: object) -> Plugins:
    class Made:
        OPEN_SCHEDULER_NAME = name
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def event_kinds(self) -> list[object]:
            return list(kinds)

    return Plugins([Made()], load_entry_points=False)


@pytest.mark.parametrize("name", sorted(EVENT_ACTIONS))
def test_a_plugin_named_booking_is_refused(name: str) -> None:
    """As one named like any other kind of the core's log: its events would pass for the core's."""
    with pytest.raises(PluginError, match=r"reserved|OPEN_SCHEDULER_NAME"):
        load(name, EventKind(f"{name}.created", _sees))


@pytest.mark.parametrize("name", ["booking.created", "other.changed", "plans", "plans.a.b", "plans.Changed", 5])
def test_an_event_kind_is_named_after_its_plugin(name: object) -> None:
    with pytest.raises(PluginError, match=r"plugin 'plans': the event kind .* must be named plans\.<name>"):
        load("plans", EventKind(name, _sees))  # pyright: ignore[reportArgumentType]


def test_an_event_kinds_name_fits_its_column() -> None:
    load("plans", EventKind("plans." + "x" * 58, _sees))
    with pytest.raises(PluginError, match="64 characters"):
        load("plans", EventKind("plans." + "x" * 59, _sees))


def test_an_event_kind_needs_its_check() -> None:
    with pytest.raises(PluginError, match=r"plugin 'plans': sees of 'plans\.changed' must be a function"):
        load("plans", EventKind("plans.changed", True))  # pyright: ignore[reportArgumentType]


def test_an_event_kind_comes_once() -> None:
    with pytest.raises(PluginError, match=r"the event kind name 'plans\.changed' comes twice"):
        load("plans", EventKind("plans.changed", _sees), EventKind("plans.changed", _sees))


def test_what_isnt_an_event_kind_is_refused() -> None:
    with pytest.raises(PluginError, match=r"event_kinds\(\) must return a list of EventKind"):
        load("plans", "plans.changed")


def test_the_event_types_list_the_plugins_kinds_after_the_cores(db: Database, plans: Plans) -> None:
    app = create_app(db, SignedIn(), plugins=[plans], load_entry_points=False, run_jobs=False)
    with TestClient(app) as client:
        found = client.get("/v1/event-types").json()
    core = [{"kind": kind, "actions": list(actions)} for kind, actions in EVENT_ACTIONS.items()]
    assert found == [*core, {"kind": "plans", "actions": ["plan_changed", "noted"]}]


# --- announcing -----------------------------------------------------------------------------------------------------


def test_an_announced_event_is_in_the_log(setup: SchedulerSession, team: WorkspaceOut) -> None:
    after = last(setup)
    announce(setup, team, revision=7, by="alice", done=True, note=None)
    [event] = setup.events.list(after=after).items
    assert (event.type, event.subject_kind, event.subject_id, event.workspace_id) == (CHANGED, "plans", OPEN, team.id)
    assert (event.actor, event.seq, event.changes, event.comment) == ("setup", after + 1, None, None)
    assert event.data == {"revision": 7, "by": "alice", "done": True, "note": None}
    assert event.data["done"] is True


def test_it_commits_with_the_write_and_keeps_its_order(setup: SchedulerSession, team: WorkspaceOut) -> None:
    after = last(setup)
    with setup.write():
        setup.announce(CHANGED, team.id, OPEN, {"revision": 1})
        setup.workspaces.update(team.id, WorkspacePatch(name="Crew"))
        setup.announce(NOTED, team.id, OPEN, {})
        assert setup.events.list(after=after).items == []  # not before the commit
    found = setup.events.list(after=after).items
    assert [event.type for event in found] == [CHANGED, "workspace.updated", NOTED]
    assert len({event.write for event in found}) == 1


def test_nothing_is_announced_when_the_write_fails(setup: SchedulerSession, team: WorkspaceOut) -> None:
    after = last(setup)
    with pytest.raises(RuntimeError, match="no"), setup.write():
        setup.announce(CHANGED, team.id, OPEN, {})
        raise RuntimeError("no")
    with setup.write(dry_run=True):
        setup.announce(CHANGED, team.id, OPEN, {})
    with setup.write():
        with pytest.raises(RuntimeError, match="part"), setup.savepoint():
            setup.announce(CHANGED, team.id, OPEN, {})  # one `setup` may hear of: only the rollback hides it
            raise RuntimeError("part")
        setup.announce(NOTED, team.id, OPEN, {})
    assert [event.type for event in setup.events.list(after=after).items] == [NOTED]


@pytest.mark.parametrize("name", ["plans.other", "plans", "booking.created", "*", "plans.*", "gone.changed"])
def test_announcing_an_undeclared_kind_raises(setup: SchedulerSession, team: WorkspaceOut, name: str) -> None:
    after = last(setup)
    with setup.write(), pytest.raises(ValueError, match="no active plugin declares the event kind"):
        setup.announce(name, team.id, OPEN, {})
    assert last(setup) == after


def test_announcing_takes_a_running_write(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    said = r"announce\(\) runs inside this session's write\(\)"
    with pytest.raises(RuntimeError, match=said):
        setup.announce(CHANGED, team.id, OPEN, {})
    with setup.read(), pytest.raises(RuntimeError, match=said):
        setup.announce(CHANGED, team.id, OPEN, {})
    with (
        scheduler.session("acme", User(id="max")) as other,
        setup.write(),
        pytest.raises(RuntimeError, match=said),
    ):
        other.announce(CHANGED, team.id, OPEN, {})  # another session's write


def test_data_holds_a_kilobyte(setup: SchedulerSession, team: WorkspaceOut) -> None:
    after = last(setup)
    fits = {f"k{n}": "é" * 100 for n in range(4)}  # two bytes each
    fits["k4"] = ""
    fits["k4"] = "x" * (1024 - len(json.dumps(fits, ensure_ascii=False, separators=(",", ":")).encode()))
    with setup.write():
        setup.announce(CHANGED, team.id, OPEN, fits)
    assert setup.events.list(after=after).items[0].data == fits
    with setup.write(), pytest.raises(ValueError, match="1025 bytes, more than 1024"):
        setup.announce(CHANGED, team.id, OPEN, {**fits, "k4": fits["k4"] + "x"})


REFUSED: dict[str, tuple[object, type[Exception]]] = {
    "a list": ({"ids": [1, 2]}, TypeError),
    "a record": ({"task": {"name": "Design"}}, TypeError),
    "a float": ({"progress": 0.5}, TypeError),
    "a UUID that isn't text": ({"task": OPEN}, TypeError),
    "a key that isn't text": ({5: 1}, TypeError),
    "no mapping": ([("a", 1)], TypeError),
    "a long text": ({"note": "x" * 256}, ValueError),
    "a long key": ({"x" * 256: 1}, ValueError),
    "a NUL, which PostgreSQL can't keep": ({"note": "a\x00b"}, ValueError),
    "half a character": ({"note": "\ud800"}, ValueError),
    "a number JavaScript can't hold": ({"n": 2**53}, ValueError),
}


@pytest.mark.parametrize("case", sorted(REFUSED))
def test_data_holds_ids_numbers_and_short_texts(setup: SchedulerSession, team: WorkspaceOut, case: str) -> None:
    data, error = REFUSED[case]
    after = last(setup)
    with setup.write(), pytest.raises(error, match=r"the data of 'plans\.plan_changed'"):
        setup.announce(CHANGED, team.id, OPEN, data)  # pyright: ignore[reportArgumentType]
    assert last(setup) == after


def test_ids_are_uuids(setup: SchedulerSession, team: WorkspaceOut) -> None:
    with setup.write():
        with pytest.raises(TypeError, match="subject_id must be a UUID"):
            setup.announce(CHANGED, team.id, str(OPEN), {})  # pyright: ignore[reportArgumentType]
        with pytest.raises(TypeError, match="workspace_id must be a UUID"):
            setup.announce(CHANGED, str(team.id), OPEN, {})  # pyright: ignore[reportArgumentType]


# --- the live stream ------------------------------------------------------------------------------------------------


def test_an_announced_event_reaches_the_stream(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut
) -> None:
    after = last(setup)
    announce(setup, team, revision=7)
    op = LivePluginOp(op="plugin", type=CHANGED, subject_id=OPEN, data={"revision": 7})
    assert heard(scheduler, "vera", team, after) == [[op]]
    message = json.loads(LiveOps(ops=[op]).model_dump_json())
    assert message == {"ops": [{"op": "plugin", "type": CHANGED, "subject_id": str(OPEN), "data": {"revision": 7}}]}


def test_an_announced_event_reaches_only_those_who_may_see_it(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    plans.members = {"max"}
    after = last(setup)
    announce(setup, team, SECRET, revision=1)
    announce(setup, team, OPEN, revision=2)
    assert plans_heard(scheduler, "vera", team, after) == [OPEN]
    assert plans_heard(scheduler, "max", team, after) == [SECRET, OPEN]


def test_it_reaches_the_streams_of_its_workspace_only(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    lab = workspace(setup, "Lab")
    let_view(setup, lab, "vera")
    after = last(setup)
    announce(setup, lab)
    assert heard(scheduler, "vera", team, after) == []
    assert plans.asked == []  # not even asked about
    assert plans_heard(scheduler, "vera", lab, after) == [OPEN]


@pytest.mark.anyio
@pytest.mark.parametrize("anyio_backend", ["asyncio"])
async def test_an_open_stream_hears_of_it_as_it_happens(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    """Over the hub, as a page's stream: the restricted plan's event moves nothing but the position."""
    scheduler.hub.ping_every = scheduler.hub.check_every = 60.0
    with scheduler.session("acme", User(id="vera")) as vera:
        stream = vera.stream(team.id)
    async with aclosing(stream.messages()) as messages:
        first = asyncio.ensure_future(anext(messages))
        async with asyncio.timeout(WAIT):
            while scheduler.hub.waiting("acme") == 0:
                await asyncio.sleep(0.005)
            await asyncio.to_thread(announce, setup, team, SECRET, revision=1)
            await asyncio.to_thread(announce, setup, team, OPEN, revision=2)
            message = await first
    assert (message.kind, message.seq) == ("ops", last(setup))
    assert message.ops == (LivePluginOp(op="plugin", type=CHANGED, subject_id=OPEN, data={"revision": 2}),)


def test_a_stream_too_far_behind_says_nothing_of_what_it_missed(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The client loads again; the answer names seqs only."""
    monkeypatch.setattr(live_module, "MAX_BEHIND", 1)
    after = last(setup)
    for revision in range(2):
        announce(setup, team, SECRET, revision=revision)
    with scheduler.session("acme", User(id="vera")) as vera, pytest.raises(EventsExpired) as refused:
        vera.live.changes(vera.live.open(team.id), after)
    assert "plans" not in str(refused.value) and refused.value.params == {"after": after}


def test_the_check_gets_the_viewer_and_their_permissions_as_they_are_now(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    """A role taken away in the events before it counts already."""
    planner = next(role for role in setup.roles.presets() if role.preset == "planner")
    principal = Principal(kind="user", id="vera")
    extra = setup.role_assignments.create(
        RoleAssignmentIn(role_id=planner.id, principal=principal, workspace_id=team.id)
    )
    after = last(setup)
    announce(setup, team, revision=1)
    heard(scheduler, "vera", team, after)
    assert {(a.user, a.subject, a.data["revision"]) for a in plans.asked} == {("vera", OPEN, 1)}
    assert all("booking.book_any" in a.permissions for a in plans.asked)
    with scheduler.session("acme", User(id="vera")) as vera:
        viewer = vera.live.open(team.id)
        setup.role_assignments.delete(extra.id)
        announce(setup, team, revision=2)
        plans.asked.clear()
        vera.live.changes(viewer, last(setup) - 2)
    [asked] = plans.asked
    assert "workspace.view" in asked.permissions and "booking.book_any" not in asked.permissions


# --- the log --------------------------------------------------------------------------------------------------------


def test_a_restricted_event_is_not_in_the_event_list(setup: SchedulerSession, team: WorkspaceOut, plans: Plans) -> None:
    """Not even for `tenant.admin`, whom the log is for: the plugin decides."""
    after = last(setup)
    announce(setup, team, SECRET, revision=1)
    announce(setup, team, OPEN, revision=2)
    assert listed(setup, after) == [OPEN]
    plans.members = {"setup"}
    assert listed(setup, after) == [SECRET, OPEN]


def test_hidden_events_dont_lengthen_a_read(setup: SchedulerSession, team: WorkspaceOut, plans: Plans) -> None:
    """A call looks at `limit` events, hidden ones included, so it asks at most that often, and its page is as short as
    a page of anything else the reader may not see."""
    after = last(setup)
    for revision in range(5):
        announce(setup, team, SECRET, revision=revision)
    page = setup.events.list(after=after, limit=3)
    assert (page.items, page.last_seq) == ([], after + 3)
    assert len(plans.asked) == 3


def test_a_private_event_shows_to_whom_the_plugin_says(setup: SchedulerSession, team: WorkspaceOut) -> None:
    after = last(setup)
    announce(setup, team, OPEN, private=True)
    [event] = setup.events.list(after=after).items
    assert "private" not in event.model_dump_json()


# --- a check that fails ---------------------------------------------------------------------------------------------


def _raises(read: Session, subject: uuid.UUID) -> object:
    if subject == SECRET:
        raise LookupError("no such plan")
    return True


def _breaks_its_read(read: Session, subject: uuid.UUID) -> object:
    """On PostgreSQL, a failed statement fails every later one of its transaction."""
    if subject == SECRET:
        read.execute(text("SELECT 1 FROM osp_plans_nowhere"))
    return _reads(read)


def _hides_its_broken_read(read: Session, subject: uuid.UUID) -> object:
    try:
        return _breaks_its_read(read, subject)
    except Exception:
        return False


def _answers_oddly(read: Session, subject: uuid.UUID) -> object:
    return True if subject == OPEN else "yes"


def _reads(read: Session) -> bool:
    """A statement of its own, which works only if the events before left the transaction whole."""
    return bool(read.scalar(select(func.count()).select_from(Workspace)))


def _reads_only(read: Session, subject: uuid.UUID) -> object:
    return _reads(read)


def _rolls_back(read: Session, subject: uuid.UUID) -> object:
    """What a plugin may well do about a statement that failed."""
    try:
        return _breaks_its_read(read, subject)
    except Exception:
        read.rollback()
        return False


def _commits(read: Session, subject: uuid.UUID) -> object:
    found = _reads(read)
    read.commit()
    return found and subject == OPEN


def _closes(read: Session, subject: uuid.UUID) -> object:
    found = _reads(read)
    read.close()
    return found and subject == OPEN


def _commits_what_broke(read: Session, subject: uuid.UUID) -> object:
    try:
        return _breaks_its_read(read, subject)
    except Exception:
        read.commit()
        return False


def _ends_the_connections_transaction(read: Session, subject: uuid.UUID) -> object:
    """Past its session, where nothing of ours can hold it back."""
    if subject == SECRET:
        _reads(read)
        read.connection().get_transaction().rollback()  # pyright: ignore[reportOptionalMemberAccess]
        return True
    return _reads(read)


def _gives_the_connection_back(read: Session, subject: uuid.UUID) -> object:
    _reads(read)
    if subject == SECRET:
        read.connection().close()
    return True


def _raises_after_ending_it(read: Session, subject: uuid.UUID) -> object:
    _ends_the_connections_transaction(read, subject)
    raise LookupError("no such plan")


def _fails_a_flush(read: Session, subject: uuid.UUID) -> object:
    """After which its session refuses every statement until someone rolls it back."""
    if subject == SECRET:
        read.add(Workspace(id=uuid.uuid4()))  # without a name
        with contextlib.suppress(Exception):
            read.flush()
        return True
    return _reads(read)


def _rename(read: Session) -> None:
    read.execute(update(Workspace).values(name="Renamed"))


def _writes(read: Session, subject: uuid.UUID) -> object:
    if subject == SECRET:
        _rename(read)
        return True
    return _reads(read)


def _writes_and_commits(read: Session, subject: uuid.UUID) -> object:
    if subject == SECRET:
        _rename(read)
        read.commit()
        return True
    return _reads(read)


def _writes_after_a_rollback(read: Session, subject: uuid.UUID) -> object:
    if subject == SECRET:
        _reads(read)
        read.rollback()
        _rename(read)
        return True
    return _reads(read)


def _leaves_a_change(read: Session, subject: uuid.UUID) -> object:
    """Changes a record, and leaves the rest to a flush that never comes."""
    for found in read.scalars(select(Workspace)):
        if subject == SECRET:
            found.name = "Renamed"
    return True


FAULTS = [
    _raises,
    _breaks_its_read,
    _hides_its_broken_read,
    _answers_oddly,
    _rolls_back,
    _commits,
    _closes,
    _commits_what_broke,
    _ends_the_connections_transaction,
    _gives_the_connection_back,
    _fails_a_flush,
    _writes,
    _writes_and_commits,
    _writes_after_a_rollback,
    _leaves_a_change,
]
WRITES = [_writes, _writes_and_commits, _writes_after_a_rollback, _leaves_a_change]
# Nothing to log: the plugin answered False, and its session is whole.
QUIET = [_rolls_back, _commits, _closes]
# The same on SQLite, where a statement that failed, and the plugin caught, leaves no trace.
CAUGHT = [_hides_its_broken_read, _commits_what_broke]


@pytest.mark.parametrize("instead", FAULTS)
def test_an_event_its_check_fails_on_is_hidden_and_the_rest_shows(
    scheduler: Scheduler,
    setup: SchedulerSession,
    team: WorkspaceOut,
    plans: Plans,
    instead: Callable[[Session, uuid.UUID], object],
) -> None:
    plans.instead = instead
    after = last(setup)
    announce(setup, team, SECRET)
    announce(setup, team, OPEN)
    setup.workspaces.update(team.id, WorkspacePatch(name="Crew"))
    assert [event.type for event in setup.events.list(after=after).items] == [CHANGED, "workspace.updated"]
    assert listed(setup, after) == [OPEN]
    sent = heard(scheduler, "vera", team, after)
    assert [type(op) for ops in sent for op in ops] == [LivePluginOp, LiveReloadOp]
    assert setup.workspaces.get(team.id).name == "Crew"


@pytest.mark.parametrize("instead", [*WRITES, _breaks_its_read, _hides_its_broken_read, _fails_a_flush])
def test_a_check_in_a_write_leaves_the_write_as_it_was(
    db: Database,
    setup: SchedulerSession,
    team: WorkspaceOut,
    plans: Plans,
    instead: Callable[[Session, uuid.UUID], object],
) -> None:
    """A read of the log joins a running write, which goes on, may still write, and commits what it did and no more."""
    plans.instead = instead
    after = last(setup)
    announce(setup, team, SECRET)
    announce(setup, team, OPEN)
    with setup.write():
        setup.workspaces.update(team.id, WorkspacePatch(description="Before"))
        assert listed(setup, after) == [OPEN]
        setup.workspaces.update(team.id, WorkspacePatch(time_zone="Europe/Berlin"))
    found = setup.workspaces.get(team.id)
    assert (found.name, found.description, found.time_zone) == ("Team", "Before", "Europe/Berlin")


@pytest.mark.parametrize("instead", [_ends_the_connections_transaction, _raises_after_ending_it])
def test_a_check_that_ends_a_running_write_fails_it(
    setup: SchedulerSession, team: WorkspaceOut, plans: Plans, instead: Callable[[Session, uuid.UUID], object]
) -> None:
    """What the write did is gone: it mustn't go on as if it weren't."""
    plans.instead = instead
    after = last(setup)
    announce(setup, team, SECRET)
    with pytest.raises(InvalidRequestError, match="ended the transaction around it"), setup.write():
        setup.workspaces.update(team.id, WorkspacePatch(name="Crew"))
        setup.events.list(after=after)
    plans.instead = None
    assert (setup.workspaces.get(team.id).name, last(setup)) == ("Team", after + 1)


def test_a_check_that_writes_holds_no_lock_for_the_rest_of_the_look(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    """On SQLite, a write that is only rolled back to a savepoint would keep the one write lock."""
    wrote: list[str] = []

    def write_then_let_another(read: Session, subject: uuid.UUID) -> object:
        if subject == SECRET:
            _rename(read)
            return True

        def other_write() -> None:
            with scheduler.session("acme", User(id="setup")) as other, other._ctx.write(wait=0) as s:  # pyright: ignore[reportPrivateUsage]
                s.execute(update(Workspace).values(description="Elsewhere"))
                wrote.append("done")

        thread = threading.Thread(target=other_write)
        thread.start()
        thread.join(WAIT)
        return True

    plans.instead = write_then_let_another
    after = last(setup)
    announce(setup, team, SECRET)
    announce(setup, team, OPEN)
    assert listed(setup, after) == [OPEN]
    assert wrote == ["done"]
    found = setup.workspaces.get(team.id)
    assert (found.name, found.description) == ("Team", "Elsewhere")


def test_a_connection_lost_in_a_check_is_the_databases_fault(
    setup: SchedulerSession, team: WorkspaceOut, plans: Plans, caplog: pytest.LogCaptureFixture
) -> None:
    """Hidden, the event would be skipped for good though nothing is wrong with it: the reader asks again instead. Also
    when the check caught the error and answered."""

    def lose(read: Session, subject: uuid.UUID) -> object:
        read.connection().invalidate()
        return False

    after = last(setup)
    announce(setup, team, OPEN)
    plans.instead = lose
    with pytest.raises(SQLAlchemyError):
        setup.events.list(after=after)
    assert caplog.records == []  # nothing to blame the plugin for
    plans.instead = None
    assert listed(setup, after) == [OPEN]


@pytest.mark.parametrize("instead", [_reads_only, _raises_after_ending_it, _writes])
def test_no_connection_goes_back_to_the_pool_read_only(
    db: Database,
    setup: SchedulerSession,
    team: WorkspaceOut,
    plans: Plans,
    instead: Callable[[Session, uuid.UUID], object],
) -> None:
    """SQLite's switch stays with the connection, which another thread may take at once, to write."""
    if db.dialect_name != "sqlite":
        pytest.skip("PostgreSQL's ends with the savepoint")
    after = last(setup)
    announce(setup, team, SECRET)
    plans.instead = instead
    returned: list[int] = []

    def listener(connection: Any, record: object) -> None:
        returned.append(connection.execute("PRAGMA query_only").fetchone()[0])

    sqlalchemy_event.listen(db.engine, "checkin", listener)
    try:
        setup.events.list(after=after)
    finally:
        sqlalchemy_event.remove(db.engine, "checkin", listener)
    assert returned and set(returned) == {0}


@pytest.mark.parametrize("instead", [_raises_after_ending_it, _gives_the_connection_back, _writes])
def test_a_connection_a_check_ran_on_can_still_write(
    setup: SchedulerSession, team: WorkspaceOut, plans: Plans, instead: Callable[[Session, uuid.UUID], object]
) -> None:
    plans.instead = instead
    after = last(setup)
    announce(setup, team, SECRET)
    for name in ("One", "Two"):
        assert listed(setup, after) == []
        setup.workspaces.update(team.id, WorkspacePatch(name=name))
    assert setup.workspaces.get(team.id).name == "Two"


@pytest.mark.parametrize("instead", [fault for fault in FAULTS if fault not in QUIET])
def test_a_failing_check_is_logged_once_per_look(
    db: Database,
    setup: SchedulerSession,
    team: WorkspaceOut,
    plans: Plans,
    caplog: pytest.LogCaptureFixture,
    instead: Callable[[Session, uuid.UUID], object],
) -> None:
    if db.dialect_name == "sqlite" and instead in CAUGHT:
        pytest.skip("SQLite's transactions outlive a failed statement")
    plans.instead = instead
    after = last(setup)
    for _ in range(4):
        announce(setup, team, SECRET)
    with caplog.at_level(logging.WARNING):
        setup.events.list(after=after)
    [record] = caplog.records
    assert "'plans.plan_changed'" in record.getMessage() and "'acme'" in record.getMessage()


def test_events_of_one_subject_read_it_once(
    db: Database, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    """`read.get()` of a record it got before in the look costs nothing, though the plugin kept nothing of it."""

    def one(read: Session, subject: uuid.UUID) -> object:
        found = read.get(Workspace, team.id)
        return found is not None and found.name == "Team"

    plans.instead = one
    after = last(setup)
    with setup.write():
        for _ in range(50):
            setup.announce(CHANGED, team.id, OPEN, {})
    statements: list[str] = []

    def listener(connection: object, cursor: object, statement: str, *rest: object) -> None:
        statements.append(statement)

    sqlalchemy_event.listen(db.engine, "before_cursor_execute", listener)
    try:
        assert len(listed(setup, after)) == 50
        many = len(statements)
        statements.clear()
        assert len(setup.events.list(after=after, limit=1).items) == 1
    finally:
        sqlalchemy_event.remove(db.engine, "before_cursor_execute", listener)
    assert many == len(statements), statements


def test_the_check_changes_nothing_of_the_event(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The feed gives one event to every stream: a check that writes into its data would change it for the next."""

    def greedy(
        read: Session, user: User, permissions: frozenset[str], subject: uuid.UUID, data: Mapping[str, Any]
    ) -> bool:
        data["revision"] = 99  # type: ignore[index]
        return True

    other = scheduler_with(scheduler.db, _Single(EventKind(CHANGED, greedy)))
    after = last(setup)
    announce(setup, team, revision=1)
    [[op]] = heard(other, "vera", team, after)
    assert op.data == {"revision": 1}


class _Single:
    OPEN_SCHEDULER_NAME = "plans"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, kind: EventKind) -> None:
        self._kind = kind

    @hookimpl
    def event_kinds(self) -> list[EventKind]:
        return [self._kind]


# --- webhooks -------------------------------------------------------------------------------------------------------


@pytest.fixture
def receiver() -> Iterator[Receiver]:
    found = Receiver()
    yield found
    found.close()


@pytest.fixture
def sending(db: Database, plans: Plans) -> Scheduler:
    return scheduler_with(db, plans, webhooks_allow_private_networks=True)


def received(receiver: Receiver) -> list[tuple[str, str]]:
    bodies = [json.loads(got.body) for got in receiver.received]
    return [(body["type"], body["subject_id"]) for body in bodies if body["subject_kind"] == "plans"]


@pytest.mark.parametrize("pattern", [CHANGED, "plans.*", "*"])
def test_a_webhook_can_subscribe_to_it_by_name(
    sending: Scheduler, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver, pattern: str
) -> None:
    setup.webhooks.create(WebhookIn(url=receiver.url, events=[pattern]))
    announce(setup, team, revision=3)
    sending.run_due_jobs()
    assert received(receiver) == [(CHANGED, str(OPEN))]
    assert json.loads(receiver.received[-1].body)["data"] == {"revision": 3}


def test_a_webhook_gets_only_the_kinds_and_workspaces_it_names(
    sending: Scheduler, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver
) -> None:
    lab = workspace(setup, "Lab")
    setup.webhooks.create(WebhookIn(url=receiver.url, events=[CHANGED], workspace_ids=[team.id]))
    announce(setup, team, name=NOTED)
    announce(setup, lab)
    sending.run_due_jobs()
    assert received(receiver) == []


def test_a_private_one_needs_include_private(
    sending: Scheduler, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver
) -> None:
    setup.webhooks.create(WebhookIn(url=f"{receiver.url}/all", events=["*"], include_private=True))
    setup.webhooks.create(WebhookIn(url=f"{receiver.url}/public", events=["*"]))
    sending.run_due_jobs()
    receiver.received.clear()
    announce(setup, team, SECRET, private=True)
    sending.run_due_jobs()
    assert [got.path for got in receiver.received] == ["/all"]
    assert received(receiver) == [(CHANGED, str(SECRET))]


def test_a_private_one_isnt_sent_once_include_private_is_off(
    sending: Scheduler, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver
) -> None:
    """Asked again at the delivery, whose job was queued before."""
    hook = setup.webhooks.create(WebhookIn(url=receiver.url, events=[CHANGED], include_private=True))
    announce(setup, team, SECRET, private=True)
    setup.webhooks.update(hook.id, WebhookPatch(include_private=False))
    sending.run_due_jobs()
    assert receiver.received == []


def test_an_event_not_known_to_be_public_counts_as_private(
    db: Database, sending: Scheduler, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver
) -> None:
    """Without the word of `announce`, a row another release wrote, say, goes only where private ones go."""
    setup.webhooks.create(WebhookIn(url=f"{receiver.url}/all", events=[CHANGED], include_private=True))
    setup.webhooks.create(WebhookIn(url=f"{receiver.url}/public", events=[CHANGED]))
    announce(setup, team)
    with db.session("acme") as s:
        s.execute(update(Event).where(Event.type == CHANGED).values(facts={}))
        s.commit()
    sending.run_due_jobs()
    assert [got.path for got in receiver.received] == ["/all"]


@pytest.mark.parametrize("pattern", ["plans.other", "plan.*", "gone.changed", "plans"])
def test_a_webhook_names_only_declared_kinds(setup: SchedulerSession, pattern: str) -> None:
    with pytest.raises(ValidationFailed) as refused:
        setup.webhooks.create(WebhookIn(url="https://hooks.example.com", events=[pattern]))
    assert [(i.code, i.path, i.params) for i in refused.value.issues] == [
        ("value.invalid", ("events", 0), {"reason": "unknown_pattern"})
    ]


# --- other plugins' handlers, and notices ---------------------------------------------------------------------------


@pytest.mark.parametrize("pattern", [CHANGED, "plans.*", "*"])
def test_another_plugins_handler_hears_it(db: Database, plans: Plans, pattern: str) -> None:
    """A private one only with `include_private`."""
    ear = Ear(pattern)
    scheduler = scheduler_with(db, ear, plans)
    with scheduler.session("acme", User(id="setup")) as s:
        team = workspace(s, "Team")
        announce(s, team, OPEN, revision=1)
        announce(s, team, SECRET, private=True)
    scheduler.run_due_jobs()
    got = {(handler, event.subject_id) for handler, event in ear.heard if event.type == CHANGED}
    assert got == {("public", OPEN), ("private", OPEN), ("private", SECRET)}


def test_a_handler_of_an_undeclared_kind_stops_startup(plans: Plans) -> None:
    for pattern in ("plans.other", "gone.*"):
        with pytest.raises(PluginError, match=r"the events of 'ear\.public'"):
            Plugins([plans, Ear(pattern)], load_entry_points=False)


def test_notices_never_hear_of_it(db: Database, plans: Plans) -> None:
    """A notice is about a booking, a series or a workspace. A kind of every event (`*`) would learn of a plan nobody
    asked `sees` about, from the event or from the other events of a write."""
    ear = Ear("booking.*")
    scheduler = Scheduler(db, Known(), plugins=[ear, plans], load_entry_points=False, schedules=False)
    with scheduler.session("acme", User(id="setup")) as s:
        team = workspace(s, "Team")
        scheduler.run_due_jobs()
        ear.noticed.clear()
        announce(s, team, SECRET, private=True)
        assert scheduler.run_due_jobs().done == 0
        with s.write():
            s.announce(CHANGED, team.id, SECRET, {}, private=True)
            s.workspaces.update(team.id, WorkspacePatch(name="Crew"))
    assert scheduler.run_due_jobs().failed == 0
    assert ear.noticed == [("workspace.updated", ["workspace.updated"])]


# --- once the plugin is gone ----------------------------------------------------------------------------------------


def test_without_its_plugin_an_event_shows_to_nobody_and_stops_nothing(
    db: Database, setup: SchedulerSession, team: WorkspaceOut, caplog: pytest.LogCaptureFixture
) -> None:
    after = last(setup)
    announce(setup, team, revision=1)
    setup.workspaces.update(team.id, WorkspacePatch(name="Crew"))
    bare = scheduler_with(db)
    with bare.session("acme", User(id="setup")) as s:
        page = s.events.list(after=after)
    assert ([event.type for event in page.items], page.last_seq) == (["workspace.updated"], after + 2)
    assert heard(bare, "vera", team, after) == [[LiveReloadOp(op="reload", reason="workspace")]]
    assert caplog.records == []


def test_a_webhook_of_a_plugin_that_is_gone_goes_on(
    db: Database, setup: SchedulerSession, team: WorkspaceOut, receiver: Receiver
) -> None:
    """A delivery queued before sends nothing and holds nothing up: the webhook's other events go out at once. An admin
    can still change it, its patterns as they were, but not name the missing kind anew."""
    hook = setup.webhooks.create(WebhookIn(url=receiver.url, events=[CHANGED, "workspace.*"]))
    announce(setup, team)
    setup.workspaces.update(team.id, WorkspacePatch(description="Before"))
    bare = scheduler_with(db, webhooks_allow_private_networks=True)
    assert bare.run_due_jobs() == JobsRun(done=1, retried=1, failed=0)
    assert [json.loads(got.body)["type"] for got in receiver.received] == ["workspace.updated"]
    receiver.received.clear()
    with bare.session("acme", User(id="setup")) as s:
        patterns = [CHANGED, "workspace.updated"]
        assert s.webhooks.update(hook.id, WebhookPatch(events=patterns)).events == patterns
        with pytest.raises(ValidationFailed):
            s.webhooks.update(hook.id, WebhookPatch(events=[CHANGED, NOTED]))
        s.workspaces.update(team.id, WorkspacePatch(name="Crew"))
    bare.run_due_jobs()
    assert [json.loads(got.body)["type"] for got in receiver.received] == ["workspace.updated"]


def test_a_handler_hears_nothing_of_a_plugin_that_is_gone(db: Database, plans: Plans) -> None:
    ear = Ear("*")
    with scheduler_with(db, ear, plans).session("acme", User(id="setup")) as s:
        announce(s, workspace(s, "Team"))
    scheduler_with(db, ear).run_due_jobs()
    assert {event.type for _, event in ear.heard} == {"workspace.created"}


def reasons(db: Database) -> set[str | None]:
    """Why the jobs that wait or failed didn't run."""
    with db.session("any") as s:
        return set(s.scalars(select(Job.last_error).where(Job.status.in_(("queued", "failed")))))


WAITS = r"no active plugin of this process declares 'plans\.plan_changed': event .* waits for one that does"


def test_an_event_waits_for_a_worker_that_has_the_plugin(
    db: Database, plans: Plans, receiver: Receiver, caplog: pytest.LogCaptureFixture
) -> None:
    """While an upgrade rolls over several instances, one without the plugin may take the job first."""
    now = datetime.now(UTC)
    ear = Ear("*")
    options: dict[str, Any] = {"clock": lambda: now, "webhooks_allow_private_networks": True}
    there = scheduler_with(db, ear, plans, **options)
    with there.session("acme", User(id="setup")) as s:
        team = workspace(s, "Team")
        s.webhooks.create(WebhookIn(url=receiver.url, events=[CHANGED]))
        there.run_due_jobs()
        ear.heard.clear()
        announce(s, team, revision=1)
    assert scheduler_with(db, ear, **options).run_due_jobs() == JobsRun(done=0, retried=3, failed=0)
    assert (receiver.received, ear.heard) == ([], [])
    [reason] = reasons(db)
    assert reason is not None and re.fullmatch(WAITS, reason) and reason in caplog.text
    now += timedelta(seconds=10)
    assert there.run_due_jobs() == JobsRun(done=3, retried=0, failed=0)
    assert received(receiver) == [(CHANGED, str(OPEN))]
    assert {handler for handler, _ in ear.heard} == {"public", "private"}


def test_an_event_waits_as_often_as_a_delivery_is_tried(db: Database, plans: Plans, receiver: Receiver) -> None:
    """Then its jobs fail, and still say why."""
    now = datetime.now(UTC)
    ear = Ear(CHANGED)
    options: dict[str, Any] = {"clock": lambda: now, "webhooks_allow_private_networks": True}
    with scheduler_with(db, ear, plans, **options).session("acme", User(id="setup")) as s:
        s.webhooks.create(WebhookIn(url=receiver.url, events=[CHANGED]))
        announce(s, workspace(s, "Team"))
    # Without the plugin, a handler that names its kind stops startup: one that hears everything stands in for it.
    bare = scheduler_with(db, Ear("*"), **options)
    for _ in range(9):
        assert bare.run_due_jobs() == JobsRun(done=0, retried=3, failed=0)
        now += timedelta(hours=27)
    assert bare.run_due_jobs() == JobsRun(done=0, retried=0, failed=3)
    [reason] = reasons(db)
    assert reason is not None and re.fullmatch(WAITS, reason)
    assert receiver.received == []


# --- other tenants --------------------------------------------------------------------------------------------------


def test_another_tenant_never_hears_it(
    db: Database, sending: Scheduler, scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans,
    receiver: Receiver,
) -> None:  # fmt: skip
    """On every path: the log, the stream both ways, webhooks and handlers' jobs."""
    with scheduler.session("globex", User(id="setup")) as other:
        theirs = workspace(other, "Theirs")
        let_view(other, theirs, "vera")
        other.webhooks.create(WebhookIn(url=receiver.url, events=["*"], include_private=True))
        sending.run_due_jobs()
        receiver.received.clear()
        before = last(other)
        announce(setup, team)
        assert (last(other), listed(other, 0)) == (before, [])
        with pytest.raises(NotFound):
            other.live.open(team.id)
    assert heard(scheduler, "vera", theirs, before, tenant="globex") == []
    assert plans.asked == []
    sending.run_due_jobs()
    assert receiver.received == []
    with db.session("any") as s:
        kinds = s.scalars(select(Job.tenant_id).where(Job.kind == "webhook.delivery", Job.payload.is_not(None)))
        assert set(kinds) == {"globex"}  # its own, before


def test_another_tenants_workspace_cant_be_announced_to(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut
) -> None:
    with scheduler.session("globex", User(id="setup")) as other:
        with other.write(), pytest.raises(NotFound):
            other.announce(CHANGED, team.id, OPEN, {})
        assert last(other) == 0


def test_the_check_reads_its_own_tenant_only(
    scheduler: Scheduler, setup: SchedulerSession, team: WorkspaceOut, plans: Plans
) -> None:
    with scheduler.session("globex", User(id="setup")) as other:
        workspace(other, "Theirs")
    counted: list[int | None] = []

    def count(read: Session, subject: uuid.UUID) -> object:
        counted.append(read.scalar(select(func.count()).select_from(Workspace)))
        return True

    plans.instead = count
    after = last(setup)
    announce(setup, team)
    assert listed(setup, after) == [OPEN]
    assert plans_heard(scheduler, "vera", team, after) == [OPEN]
    assert counted == [1, 1, 1]
