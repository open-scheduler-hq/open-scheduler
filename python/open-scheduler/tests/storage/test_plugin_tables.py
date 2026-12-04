"""A plugin's tables in use (M4 spec §6): the tenant filter covers its tenant tables, the database deletes its rows
with the core's rows they point at, and a system session reads its system tables only."""

import uuid

import pytest
from sqlalchemy import select

from open_scheduler.service import Scheduler
from open_scheduler.storage import Database, TenantNotSetError

from ..plugins.notes import Note, Share
from ..service.build import book
from ..service.conftest import ALICE
from ..service.series_build import Clock, make_lab, sessions, week


def scheduler(db: Database) -> Scheduler:
    return Scheduler(db, load_entry_points=False, clock=Clock())


def add_note(db: Database, booking_id: uuid.UUID, text: str, tenant: str = "acme") -> None:
    with db.session(tenant) as s, s.begin():
        s.add(Note(booking_id=booking_id, author="alice", text=text))


def notes(db: Database, tenant: str = "acme") -> list[str]:
    with db.session(tenant) as s:
        return sorted(s.scalars(select(Note.text)))


def test_deleting_a_booking_deletes_its_notes(db: Database) -> None:
    with scheduler(db).session("acme", ALICE) as s:
        lab = make_lab(s)
        first = book(s, lab.session, week(1), week(1, 11), lab.microscope)
        second = book(s, lab.session, week(2), week(2, 11), lab.microscope)
    add_note(db, first.id, "first")
    add_note(db, second.id, "second")
    with scheduler(db).session("acme", ALICE) as s:
        s.bookings.delete(first.id)
    assert notes(db) == ["second"]


def test_deleting_a_series_deletes_its_occurrences_notes(db: Database) -> None:
    with scheduler(db).session("acme", ALICE) as s:
        lab = make_lab(s)
        series = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
        single = book(s, lab.session, week(5), week(5, 11), lab.microscope)
    for occurrence in series.bookings:
        add_note(db, occurrence.id, "occurrence")
    add_note(db, single.id, "single")
    with scheduler(db).session("acme", ALICE) as s:
        s.series.delete(series.id)
    assert notes(db) == ["single"]


def test_deleting_a_workspace_deletes_its_bookings_notes(db: Database) -> None:
    with scheduler(db).session("acme", ALICE) as s:
        lab, kept = make_lab(s), make_lab(s)
        series = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
        single = book(s, lab.session, week(5), week(5, 11), lab.microscope)
        other = book(s, kept.session, week(5), week(5, 11), kept.microscope)
    for booking in (*series.bookings, single):
        add_note(db, booking.id, "gone")
    add_note(db, other.id, "kept")
    with scheduler(db).session("acme", ALICE) as s:
        s.workspaces.delete(lab.ws.id)
    assert notes(db) == ["kept"]


def test_a_tenants_notes_are_its_own(db: Database) -> None:
    with scheduler(db).session("acme", ALICE) as s:
        lab = make_lab(s)
        booking = book(s, lab.session, week(1), week(1, 11), lab.microscope)
    add_note(db, booking.id, "mine")
    assert notes(db, "globex") == []
    assert notes(db) == ["mine"]


def test_a_system_session_reads_system_tables_only(db: Database) -> None:
    with db.system_session() as s, s.begin():
        s.add(Share(token="t" * 32, text="shared"))
    with db.system_session() as s:
        assert list(s.scalars(select(Share.text))) == ["shared"]
        with pytest.raises(TenantNotSetError):
            s.scalars(select(Note)).all()
    with scheduler(db).session("acme", ALICE) as s:
        lab = make_lab(s)
        booking = book(s, lab.session, week(1), week(1, 11), lab.microscope)
    with db.system_session() as s:
        s.add(Note(booking_id=booking.id, author="alice", text="lost"))
        with pytest.raises(TenantNotSetError):
            s.flush()
