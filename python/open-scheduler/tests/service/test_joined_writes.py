"""Service calls join a write of their session (M4 spec §13.3: "part E lets the services join a write that is
already open"). A call inside `session.write()` runs in that transaction: no commit, event numbering or listeners of
its own, so everything commits together or not at all. `session.savepoint()` runs a part that may fail alone. Another
session's write in the same thread is still refused at once (review I3 of M4 part A)."""

import time
import uuid

import pytest
from sqlalchemy import func, select

from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import Conflict, NotFound, SeriesRejected
from open_scheduler.hooks import User
from open_scheduler.schemas import BookingIn, BookingTypePatch, ResourcePatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage.models import Event

from .build import alloc, at, book, booking_type, workspace
from .conftest import ALICE
from .series_build import make_lab, series_in

BOB = User(id="bob", display_name="Bob")


class Boom(Exception):
    pass


def last_seq(s: SchedulerSession) -> int:
    with s.read() as session:
        return session.scalar(select(func.coalesce(func.max(Event.seq), 0))) or 0


def logged_since(s: SchedulerSession, seq: int) -> list[tuple[str, int]]:
    with s.read() as session:
        rows = session.execute(select(Event.type, Event.seq).where(Event.seq > seq).order_by(Event.seq))
        return [(type_, number) for type_, number in rows]


def names(s: SchedulerSession) -> list[str]:
    return [w.name for w in s.workspaces.list().items]


def test_service_calls_inside_a_write_commit_together_with_their_events_in_order(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        before = last_seq(s)
        with s.write():
            ws = workspace(s, "Rooms")
            kind = booking_type(s, ws, "Meeting")
            assert logged_since(s, before) == []  # numbered at the one commit, not before
        assert s.booking_types.get(kind.id).workspace_id == ws.id
        assert logged_since(s, before) == [("workspace.created", before + 1), ("booking_type.created", before + 2)]


def test_a_raise_rolls_every_joined_call_back(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        before = last_seq(s)
        with pytest.raises(Boom), s.write():
            ws = workspace(s, "Gone")
            booking_type(s, ws, "Gone too")
            raise Boom
        assert "Gone" not in names(s)
        assert last_seq(s) == before


def test_a_service_read_inside_a_write_sees_the_writes_changes(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s, s.write():
        ws = workspace(s, "Seen")
        assert s.workspaces.get(ws.id).name == "Seen"
        assert "Seen" in names(s)


def test_a_service_call_inside_a_read_joins_it_but_a_write_there_is_refused(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        ws = workspace(s, "Lab")
        with s.read():
            assert s.workspaces.get(ws.id).id == ws.id
        with pytest.raises(RuntimeError, match=r"can't start inside a read"), s.read():
            workspace(s, "Not in a read")
        assert "Not in a read" not in names(s)


def test_another_sessions_write_in_the_thread_is_refused_at_once(scheduler: Scheduler) -> None:
    started = time.monotonic()
    with scheduler.session("acme", ALICE) as alice, scheduler.session("acme", BOB) as bob:
        with pytest.raises(RuntimeError, match=r"another session"), alice.write():
            workspace(alice, "Alice's")
            workspace(bob, "Bob's")
        with pytest.raises(RuntimeError, match=r"another session"), alice.write():
            bob.workspaces.list()
        assert time.monotonic() - started < 2
        assert {"Alice's", "Bob's"}.isdisjoint(names(alice))


def test_a_rejected_booking_in_a_savepoint_leaves_the_write_usable(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        before = last_seq(s)
        with s.write():
            first = book(s, lab.session, at(9), at(10), lab.microscope)
            with pytest.raises(Conflict), s.savepoint():
                book(s, lab.session, at(9.5), at(10.5), lab.microscope)
            last = book(s, lab.session, at(11), at(12), lab.microscope)
        found = s.bookings.list(workspace_id=lab.ws.id, start=at(0), end=at(24)).items
        assert sorted(b.id for b in found) == sorted([first.id, last.id])
        assert [type_ for type_, _ in logged_since(s, before)] == ["booking.created", "booking.created"]


def test_a_raise_inside_a_savepoint_that_isnt_caught_rolls_the_whole_write_back(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        with pytest.raises(Boom), s.write():
            workspace(s, "Kept?")
            with s.savepoint():
                workspace(s, "Inside")
                raise Boom
        assert {"Kept?", "Inside"}.isdisjoint(names(s))


def test_a_savepoint_outside_a_write_is_refused(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        with pytest.raises(RuntimeError, match=r"savepoint"), s.savepoint():
            pass
        with pytest.raises(RuntimeError, match=r"savepoint"), s.read(), s.savepoint():
            pass


def test_a_joined_dry_run_keeps_nothing_of_itself_and_everything_else(scheduler: Scheduler) -> None:
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        before = last_seq(s)
        with s.write():
            ws = workspace(s, "Real")
            dry = s.bookings.create(
                BookingIn(booking_type_id=lab.session.id, start=at(9), end=at(10), resources=[alloc(lab.microscope)]),
                dry_run=True,
            )
            real = book(s, lab.session, at(9), at(10), lab.microscope)  # the dry run left no booking in its way
        with pytest.raises(NotFound):
            s.bookings.get(dry.id)
        assert s.bookings.get(real.id).id == real.id
        assert s.workspaces.get(ws.id).name == "Real"
        assert [type_ for type_, _ in logged_since(s, before)] == ["workspace.created", "booking.created"]
        assert isinstance(dry.id, uuid.UUID)


def created_facts(s: SchedulerSession, seq: int) -> list[tuple[str, list[str], dict[str, str]]]:
    with s.read() as session:
        rows = session.scalars(
            select(Event.facts).where(Event.seq > seq, Event.type == "booking.created").order_by(Event.seq)
        )
        return [(f["after"]["privacy"], f["after"]["private_keys"], f["after"]["users"]) for f in rows]


def test_the_calls_after_a_change_in_a_write_see_it(scheduler: Scheduler) -> None:
    """Review I2: what the operation keeps about records (event facts, the types' privacy, the resources' users) is
    dropped after each joined call that changed something, so a later booking's event isn't stored with its type's
    old privacy and its resource's old user, which a webhook without private data would then be sent."""
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        before = last_seq(s)
        with s.write():
            book(s, lab.session, at(9), at(10), lab.microscope)
            why = FieldDef(key="why", label="Why", type="text", private=True)
            s.booking_types.update(lab.session.id, BookingTypePatch(privacy="private", field_defs=[why]))
            s.resources.update(lab.microscope.id, ResourcePatch(user_id="bob"))
            book(s, lab.session, at(11), at(12), lab.microscope, fields={"why": "A secret reason"})
        assert created_facts(s, before) == [
            ("public", [], {}),
            ("private", ["why"], {str(lab.microscope.id): "bob"}),
        ]


def test_a_call_that_fails_inside_a_write_and_is_caught_leaves_nothing(scheduler: Scheduler) -> None:
    """Review I5: a joined call runs in a savepoint, so one that raises leaves none of its rows or events, and the
    write carries on."""
    with scheduler.session("acme", ALICE) as s:
        lab = make_lab(s)
        blocking = book(s, lab.session, at(9, 2), at(10, 2), lab.microscope)  # the series' third day
        before = last_seq(s)
        with s.write():
            daily = series_in(lab.session, at(9), at(10), lab.microscope, rule="FREQ=DAILY;COUNT=3")
            with pytest.raises(SeriesRejected):
                s.series.create(daily)
            last = book(s, lab.session, at(13), at(14), lab.microscope)
        found = s.bookings.list(workspace_id=lab.ws.id, start=at(0), end=at(0, 4)).items
        assert sorted(b.id for b in found) == sorted([blocking.id, last.id])
        assert s.series.list(workspace_id=lab.ws.id).items == []
        assert [type_ for type_, _ in logged_since(s, before)] == ["booking.created"]
