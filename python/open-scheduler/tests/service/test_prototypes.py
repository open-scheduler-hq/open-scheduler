"""A kind's prototype booking type takes no bookings, and a prototype quota counts nothing (M10 spec §3.6)."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select, update

from open_scheduler.errors import InvalidState, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingIn,
    BookingPatch,
    BookingTypeOut,
    BookingTypePatch,
    CarryOverRunIn,
    QuotaIn,
    QuotaOut,
    ResourceOut,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.carry_over import CARRY_OVER_QUOTA
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job, Quota

from .build import alloc, at, book, booking_type, place, problems, resource, workspace
from .series_build import Clock, repeat

ADMIN = User(id="admin")


@pytest.fixture
def s(db: Database) -> SchedulerSession:
    return Scheduler(db, load_entry_points=False).session("acme", ADMIN).__enter__()


def a_proto(s: SchedulerSession, ws: WorkspaceOut, kind: str = "course", **kw: Any) -> BookingTypeOut:
    return booking_type(s, ws, f"{kind} pattern", kind=kind, prototype=True, **kw)


def placed(s: SchedulerSession, ws: WorkspaceOut, name: str = "R") -> ResourceOut:
    row = resource(s, name)
    place(s, ws, row)
    return row


def reasons(error: ValidationFailed) -> list[tuple[str, tuple[str | int, ...], object]]:
    return [(code, path, params.get("reason")) for code, path, params in problems(error)]


def a_quota(s: SchedulerSession, ws: WorkspaceOut, types: list[BookingTypeOut], **kw: Any) -> QuotaOut:
    data: dict[str, Any] = {
        "workspace_id": ws.id,
        "name": "Q",
        "booking_type_ids": [t.id for t in types],
        "unit": "bookings",
        "per": "workspace",
        "period": "none",
        "allowance": 5,
    }
    return s.quotas.create(QuotaIn.model_validate(data | kw))


def test_a_prototype_has_a_kind_and_is_the_only_one_of_it(s: SchedulerSession) -> None:
    lab, office = workspace(s, "Lab"), workspace(s, "Office")
    with pytest.raises(ValidationFailed) as kindless:
        booking_type(s, lab, "P", prototype=True)
    assert reasons(kindless.value) == [("value.invalid", ("prototype",), "prototype_kind")]
    a_proto(s, lab)
    with pytest.raises(ValidationFailed) as taken:
        a_proto(s, lab)
    assert reasons(taken.value) == [("value.invalid", ("prototype",), "prototype_taken")]
    plain = booking_type(s, lab, "Plain", kind="course")
    with pytest.raises(ValidationFailed) as made:
        s.booking_types.update(plain.id, BookingTypePatch(prototype=True))
    assert reasons(made.value) == [("value.invalid", ("prototype",), "prototype_taken")]
    a_proto(s, office)  # another workspace's is its own


def test_a_type_in_use_cannot_become_a_prototype(s: SchedulerSession) -> None:
    ws = workspace(s)
    row = placed(s, ws)
    booked, repeated = booking_type(s, ws, "Booked", kind="course"), booking_type(s, ws, "Repeated", kind="trip")
    book(s, booked, at(9), at(10), row)
    repeat(s, repeated, at(11), at(12), row)
    for used in (booked, repeated):
        with pytest.raises(ValidationFailed) as refused:
            s.booking_types.update(used.id, BookingTypePatch(prototype=True))
        assert reasons(refused.value) == [("value.invalid", ("prototype",), "prototype_in_use")]


def test_a_prototype_takes_no_bookings(s: SchedulerSession) -> None:
    ws = workspace(s)
    row = placed(s, ws)
    proto, plain = a_proto(s, ws), booking_type(s, ws, "Plain")
    refused = [("booking_type.prototype", ("booking_type_id",), None)]
    with pytest.raises(ValidationFailed) as made:
        book(s, proto, at(9), at(10), row)
    assert reasons(made.value) == refused
    booked = book(s, plain, at(9), at(10), row)
    with pytest.raises(ValidationFailed) as moved:
        s.bookings.update(booked.id, BookingPatch(booking_type_id=proto.id))
    assert reasons(moved.value) == refused
    with pytest.raises(ValidationFailed) as repeated:
        repeat(s, proto, at(11), at(12), row)
    assert reasons(repeated.value) == refused
    with pytest.raises(ValidationFailed) as free:
        s.availability.free(ws.id, [row.id], start=at(0), end=at(0, 7), length="PT1H", booking_type_id=proto.id)
    assert reasons(free.value) == refused


def test_a_prototype_quota_counts_one_prototype_type_alone(s: SchedulerSession) -> None:
    ws = workspace(s)
    proto, other_proto, plain = a_proto(s, ws), a_proto(s, ws, "trip"), booking_type(s, ws, "Plain", kind="course")
    refused = [("value.invalid", ("prototype",), "prototype_quota")]
    for types in ([proto, other_proto], [plain]):
        with pytest.raises(ValidationFailed) as wrong:
            a_quota(s, ws, types, prototype=True)
        assert reasons(wrong.value) == refused
    a_quota(s, ws, [proto], prototype=True)
    with pytest.raises(ValidationFailed) as second:
        a_quota(s, ws, [proto], prototype=True)
    assert reasons(second.value) == refused
    with pytest.raises(ValidationFailed) as unmade:
        s.booking_types.update(proto.id, BookingTypePatch(prototype=False))
    assert reasons(unmade.value) == refused


def test_prototype_quotas_are_skipped_by_the_booking_check(s: SchedulerSession) -> None:
    ws = workspace(s)
    row = placed(s, ws)
    proto, plain = a_proto(s, ws), booking_type(s, ws, "Plain")
    quota = a_quota(s, ws, [proto], prototype=True, allowance=0, on_exceed="reject")
    with s.write() as raw:  # the one way it could count a type that isn't a prototype
        raw.execute(update(Quota).where(Quota.id == quota.id).values(booking_type_ids=[str(plain.id)]))
    checked = s.bookings.create(
        BookingIn(booking_type_id=plain.id, start=at(9), end=at(10), resources=[alloc(row)]), dry_run=True
    )
    assert [u.quota_id for u in checked.usage or []] == []
    assert checked.warnings == []
    book(s, plain, at(9), at(10), row)  # saved


def test_prototype_quotas_show_no_balances(s: SchedulerSession) -> None:
    ws = workspace(s)
    quota = a_quota(s, ws, [a_proto(s, ws)], prototype=True)
    assert s.quotas.balances(quota.id).items == []


def test_the_carry_over_schedule_skips_prototype_quotas(db: Database) -> None:
    clock = Clock(datetime(2027, 1, 4, 9, tzinfo=UTC))
    scheduler = Scheduler(db, load_entry_points=False, clock=clock)
    with scheduler.session("acme", ADMIN) as s:
        ws = workspace(s)
        quota = a_quota(
            s, ws, [a_proto(s, ws)], prototype=True, unit="days", period="year", carry_over={"max": Decimal(5)}
        )
        clock.now = datetime(2028, 1, 1, 9, tzinfo=UTC)
        scheduler.run_due_jobs()
        with db.session("any") as raw:  # a system table
            queued = [j.payload for j in raw.scalars(select(Job).where(Job.kind == CARRY_OVER_QUOTA))]
        assert {"quota_id": str(quota.id)} not in queued
        with pytest.raises(InvalidState) as refused:
            s.quotas.carry_over(quota.id, CarryOverRunIn())
        assert refused.value.code == "quota.no_carry_over"
