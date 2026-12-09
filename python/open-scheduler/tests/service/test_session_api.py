"""What a plugin's handlers get from the session (M4 spec §3): its own reads and writes with the tenant filter,
`authorize` as the services ask it, a session without a tenant for system tables, and user ids the host can't use."""

import uuid

import pytest
from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database, TenantNotSetError

from ..plugins.notes import NOTES, Note, Share
from .build import book, workspace
from .conftest import ALICE
from .series_build import Clock, make_lab, week


class Recording:
    """Hooks that record every check and refuse the actions in `deny`."""

    def __init__(self) -> None:
        self.checks: list[AuthCheck] = []
        self.deny: set[str] = set()

    def get_tenant_id(self, request: Request) -> str:
        return "acme"

    def get_current_user(self, request: Request) -> User | None:
        return ALICE

    def authorize(self, check: AuthCheck) -> bool:
        self.checks.append(check)
        return check.action not in self.deny


def a_booking(scheduler: Scheduler, tenant: str = "acme") -> uuid.UUID:
    with scheduler.session(tenant, ALICE) as s:
        lab = make_lab(s)
        return book(s, lab.session, week(1), week(1, 11), lab.microscope).id


@pytest.fixture
def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, plugins=[NOTES], load_entry_points=False, clock=Clock())


def test_reads_and_writes_are_the_tenants_own(scheduler: Scheduler) -> None:
    booking = a_booking(scheduler)
    with scheduler.session("acme", ALICE) as session, session.write() as s:
        s.add(Note(booking_id=booking, author="alice", text="acme's"))
    with scheduler.session("acme", ALICE) as session, session.read() as s:
        assert list(s.scalars(select(Note.text))) == ["acme's"]
    with scheduler.session("globex", ALICE) as session, session.read() as s:
        assert list(s.scalars(select(Note.text))) == []


def test_a_write_that_raises_rolls_back(scheduler: Scheduler) -> None:
    booking = a_booking(scheduler)
    with scheduler.session("acme", ALICE) as session:
        with pytest.raises(RuntimeError), session.write() as s:
            s.add(Note(booking_id=booking, author="alice", text="lost"))
            s.flush()
            raise RuntimeError("the handler failed")
        with session.read() as s:
            s.add(Note(booking_id=booking, author="alice", text="never committed"))
            s.flush()
        with session.write(dry_run=True) as s:
            s.add(Note(booking_id=booking, author="alice", text="a dry run"))
        with session.read() as s:
            assert list(s.scalars(select(Note.text))) == []


def test_a_service_call_inside_a_write_joins_it(scheduler: Scheduler) -> None:
    """Review I3 of M4 part A refused a service call inside the plugin's write, which on a connection of its own waited
    out SQLite's lock or committed apart from it on PostgreSQL. Since part E it joins the write (M4 spec §13.3): the
    note and the booking's deletion commit together, and with a raise neither does."""
    booking = a_booking(scheduler)
    with scheduler.session("acme", ALICE) as session:
        with pytest.raises(LookupError), session.write() as s:
            s.add(Note(booking_id=booking, author="alice", text="goes with the booking"))
            s.flush()
            session.bookings.delete(booking)
            raise LookupError("changed my mind")
        with session.read() as s:
            assert list(s.scalars(select(Note.text))) == []
        assert session.bookings.get(booking).id == booking
        other = a_booking(scheduler)
        with session.write() as s:
            s.add(Note(booking_id=other, author="alice", text="kept"))
            s.flush()
            session.bookings.delete(booking)
        with session.read() as s:
            assert list(s.scalars(select(Note.text))) == ["kept"]
        with pytest.raises(NotFound):
            session.bookings.get(booking)


def test_a_service_read_inside_a_write_sees_its_changes_and_reads_nest(scheduler: Scheduler) -> None:
    """A service's read inside the plugin's write joins it, so it sees the write's changes; inside a read, the
    services' reads work."""
    booking = a_booking(scheduler)
    with scheduler.session("acme", ALICE) as session:
        with session.write():
            session.bookings.delete(booking)
            with pytest.raises(NotFound):
                session.bookings.get(booking)
        with session.read() as s:
            assert list(s.scalars(select(Note.text))) == []
            with pytest.raises(NotFound):
                session.bookings.get(booking)


def test_authorize_asks_the_host_with_the_workspace_given(db: Database) -> None:
    hooks = Recording()
    scheduler = Scheduler(db, hooks, plugins=[NOTES], load_entry_points=False, clock=Clock())
    with scheduler.session("acme", ALICE) as session:
        lab = workspace(session)
        session.authorize("workspace.view", workspace_id=lab.id)  # in a read of its own
        with session.read():
            session.authorize("workspace.view", workspace_id=lab.id)  # in the running read
        hooks.deny = {"workspace.view"}
        with pytest.raises(Forbidden):
            session.authorize("workspace.view", workspace_id=lab.id)
    checks = [check for check in hooks.checks if check.action == "workspace.view"]
    assert [(check.target, check.workspace_id) for check in checks] == [(None, lab.id)] * 3


def test_authorize_takes_the_workspace_of_a_target(db: Database) -> None:
    hooks = Recording()
    scheduler = Scheduler(db, hooks, plugins=[NOTES], load_entry_points=False, clock=Clock())
    with scheduler.session("acme", ALICE) as session:
        lab, other = workspace(session), workspace(session, "Other")
        session.authorize("workspace.admin", lab)
        session.authorize("workspace.admin", lab, workspace_id=other.id)  # the workspace given wins
    checks = [check for check in hooks.checks if check.action == "workspace.admin" and check.target == lab]
    assert [check.workspace_id for check in checks] == [lab.id, other.id]


@pytest.mark.parametrize("action", ["notes.unknown", "nonsense", "booking"])
def test_authorize_refuses_actions_nobody_declared(scheduler: Scheduler, action: str) -> None:
    with scheduler.session("acme", ALICE) as session, pytest.raises(ValueError, match=action):
        session.authorize(action)


def test_a_system_read_reads_system_tables_only(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as session, session.write() as s:
        s.add(Share(token="t" * 32, text="shared"))  # a system table: a tenant's write may add to it
    with scheduler.system_read() as s:
        assert list(s.scalars(select(Share.text))) == ["shared"]
        with pytest.raises(TenantNotSetError):
            s.scalars(select(Note)).all()


@pytest.mark.parametrize("user_id", ["open-scheduler", "plugin:notes", "plugin:", "open-scheduler:purged"])
def test_the_librarys_user_ids_are_refused(scheduler: Scheduler, user_id: str) -> None:
    with pytest.raises(ValueError, match="reserved"), scheduler.session("acme", User(id=user_id)):
        pass
    with pytest.raises(ValueError, match="reserved"):
        scheduler.bootstrap_owner("acme", user_id)
