"""Anonymizing a resource (M10 spec §3.11): the row and its bookings stay, what identifies it goes."""

import re
import uuid
from decimal import Decimal

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import AllowAll, User
from open_scheduler.schemas import QuotaIn, ResourceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, calendar, place, resource, resource_type, workspace
from .targeted import Recording, targeted

CODE = FieldDef(key="code", label="Code", type=FieldType.TEXT, private=True)
CLEARED = frozenset({"name", "fields", "user_id", "description", "metadata", "external_id"})


def member(s: SchedulerSession, name: str = "Ann Example") -> ResourceOut:
    kind = resource_type(s, "Member", field_defs=[CODE])
    own = calendar(s, f"{name}'s hours")
    return resource(
        s,
        name,
        type_=kind,
        fields={"code": "A-1"},
        user_id="u-ann",
        calendar_id=own.id,
        description="Joined in spring",
        metadata={"badge": 7},
        external_id=f"ext-{name}",
    )


def test_it_clears_what_identifies_and_keeps_the_bookings(s: SchedulerSession) -> None:
    ws = workspace(s)
    ann = member(s)
    place(s, ws, ann)
    booking = book(s, booking_type(s, ws), at(9), at(10), ann)
    out = s.resources.anonymize(ann.id)
    assert re.fullmatch(r"Former member \d{6}", out.name)
    assert (out.fields, out.user_id, out.description, out.metadata, out.external_id) == ({}, None, None, {}, None)
    assert s.resources.get(ann.id).name == out.name
    assert [a.resource_id for a in s.bookings.get(booking.id).resources] == [ann.id]
    assert s.resources.anonymize(ann.id).name == out.name  # again: the same


def test_it_keeps_its_calendar_and_renames_its_own(s: SchedulerSession) -> None:
    """Working hours count usage and pro-rating, so the calendar stays; one only it uses loses its name."""
    ann = member(s)
    assert ann.calendar_id is not None
    out = s.resources.anonymize(ann.id)
    assert out.calendar_id == ann.calendar_id
    assert s.calendars.get(ann.calendar_id).name == out.name
    shared = calendar(s, "Shared hours")
    one = resource(s, "One", calendar_id=shared.id)
    resource(s, "Two", calendar_id=shared.id)
    s.resources.anonymize(one.id)
    assert s.calendars.get(shared.id).name == "Shared hours"


def test_its_events_keep_no_value_it_cleared(s: SchedulerSession) -> None:
    start = s.events.list().last_seq
    ann = member(s)
    s.resources.anonymize(ann.id)
    logged = s.events.list(after=start, limit=500).items
    [event] = [e for e in logged if e.type == "resource.updated" and e.subject_id == ann.id]
    assert set(event.changes or {}) >= {"name", "fields", "user_id", "description", "metadata", "external_id"}
    assert set((event.changes or {}).values()) == {None}
    renamed = [e for e in logged if e.type == "calendar.updated"]
    assert [set((e.changes or {}).values()) for e in renamed] == [{None}]


def test_the_name_follows_the_tenants_language(db: Database) -> None:
    class German(AllowAll):
        def tenant_locale(self, tenant_id: str) -> str | None:
            return "de"

    with Scheduler(db, German(), load_entry_points=False).session("acme", User(id="owner")) as s:
        out = s.resources.anonymize(resource(s, "Ann").id)
        assert re.fullmatch(r"Ehemaliges Mitglied \d{6}", out.name)


def test_another_subjects_balance_doesnt_change(s: SchedulerSession) -> None:
    ws = workspace(s)
    kind = booking_type(s, ws)
    ann, ben = resource(s, "Ann"), resource(s, "Ben")
    for row in (ann, ben):
        place(s, ws, row)
        book(s, kind, at(9), at(17), row)
    quota = s.quotas.create(
        QuotaIn(
            workspace_id=ws.id,
            name="Days",
            booking_type_ids=[kind.id],
            unit="days",
            per="resource",
            period="none",
            allowance=Decimal(10),
        )
    )
    before = {b.subject: b for b in s.quotas.balances(quota.id).items}
    s.resources.anonymize(ann.id)
    after = {b.subject: b for b in s.quotas.balances(quota.id).items}
    assert after == before


def test_it_asks_resource_write_with_the_anonymize_op_and_every_key_it_clears(db: Database) -> None:
    host = Recording(lambda check: True)
    with Scheduler(db, host, load_entry_points=False).session("acme", User(id="owner")) as s:
        ann = member(s)
        host.checks.clear()
        s.resources.anonymize(ann.id)
        [(action, target)] = targeted(host)
        assert (action, target.op, target.changes) == ("resource.write", "anonymize", CLEARED)
        assert isinstance(target.record, ResourceOut) and target.record.id == ann.id


def test_a_refusal_changes_nothing(db: Database) -> None:
    host = Recording(lambda check: check.action != "resource.write" or getattr(check.target, "op", "") != "anonymize")
    with Scheduler(db, host, load_entry_points=False).session("acme", User(id="owner")) as s:
        ann = member(s)
        with pytest.raises(Forbidden):
            s.resources.anonymize(ann.id)
        assert s.resources.get(ann.id).name == "Ann Example"


def test_an_unknown_resource_is_not_found(s: SchedulerSession) -> None:
    with pytest.raises(NotFound):
        s.resources.anonymize(uuid.uuid4())
