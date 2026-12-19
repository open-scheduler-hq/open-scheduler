"""Booking types limited to resource types (M10 spec §3.6): a booking adds only resources of the listed types;
resources it already has keep passing when the list narrows; empty: any type."""

import uuid

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import (
    BookingPatch,
    BookingTypeCopyIn,
    BookingTypePatch,
    FreeTimeOut,
    ResourceOut,
    SeriesPatch,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession

from .build import alloc, at, book, booking_type, place, problems, resource, resource_type, workspace
from .conftest import ALICE
from .series_build import repeat


def rooms(s: SchedulerSession) -> tuple[WorkspaceOut, ResourceOut, ResourceOut]:
    """A workspace with a device and a member row."""
    ws = workspace(s)
    device = resource(s, "Probe", type_=resource_type(s, "Device"))
    member = resource(s, "Ann", type_=resource_type(s, "Member"))
    place(s, ws, device)
    place(s, ws, member)
    return ws, device, member


def other_type(member: ResourceOut, index: int) -> tuple[str, tuple[str | int, ...], dict[str, object]]:
    params: dict[str, object] = {"resource_id": str(member.id), "resource_type_id": str(member.resource_type_id)}
    return ("booking.resource_type", ("resources", index, "resource_id"), params)


def refused(write: object) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    assert callable(write)
    with pytest.raises(ValidationFailed) as error:
        write()
    return problems(error.value)


def test_a_booking_adds_only_resources_of_the_listed_types(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id])
    assert use.resource_type_ids == [device.resource_type_id]
    book(s, use, at(9), at(10), device)
    assert refused(lambda: book(s, use, at(11), at(12), member)) == [other_type(member, 0)]
    assert refused(lambda: book(s, use, at(11), at(12), device, member)) == [other_type(member, 1)]


def test_an_empty_list_books_any_type(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    use = booking_type(s, ws, "Use")
    assert use.resource_type_ids == []
    book(s, use, at(9), at(10), device, member)


def test_narrowing_the_list_keeps_existing_bookings_editable(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    other = resource(s, "Ben", type_=s.resource_types.get(member.resource_type_id))
    place(s, ws, other)
    use = booking_type(s, ws, "Use")
    booking = book(s, use, at(9), at(10), member)
    s.booking_types.update(use.id, BookingTypePatch(resource_type_ids=[device.resource_type_id]))
    moved = s.bookings.update(booking.id, BookingPatch(start=at(10), end=at(11), description="later"))
    assert moved.description == "later"
    added = BookingPatch(resources=[alloc(member), alloc(other)])
    assert refused(lambda: s.bookings.update(booking.id, added)) == [other_type(other, 1)]


def test_a_booking_moved_to_the_type_meets_its_list(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    plain = booking_type(s, ws, "Plain")
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id])
    booking = book(s, plain, at(9), at(10), member)
    assert refused(lambda: s.bookings.update(booking.id, BookingPatch(booking_type_id=use.id))) == [
        other_type(member, 0)
    ]


def test_a_series_meets_the_list_and_a_reschedule_after_narrowing_too(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id])
    assert refused(lambda: repeat(s, use, at(9), at(10), member, rule="FREQ=DAILY;COUNT=2")) == [other_type(member, 0)]
    plain = booking_type(s, ws, "Plain")
    made = repeat(s, plain, at(9), at(10), member, rule="FREQ=DAILY;COUNT=3")
    s.booking_types.update(plain.id, BookingTypePatch(resource_type_ids=[device.resource_type_id]))
    s.series.update(made.id, SeriesPatch(description="kept"))  # a template change keeps the series' resources
    later = SeriesPatch(start=at(10), end=at(11))
    assert [p[0] for p in refused(lambda: s.series.update(made.id, later))] == ["booking.resource_type"]


def test_free_time_refuses_other_types_resources(s: SchedulerSession) -> None:
    ws, device, member = rooms(s)
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id])

    def free(*ids: uuid.UUID) -> FreeTimeOut:
        return s.availability.free(ws.id, ids, start=at(0, 1), end=at(0, 2), length="PT1H", booking_type_id=use.id)

    both = free(device.id, member.id)
    assert (both.refused, both.slots) == ([member.id], [])
    assert free(device.id).slots


def test_listed_types_must_exist(scheduler: Scheduler, s: SchedulerSession) -> None:
    ws, device, _ = rooms(s)
    with scheduler.session("globex", ALICE) as other:
        theirs = resource_type(other, "Theirs")
    wanted = [device.resource_type_id, uuid.uuid4(), theirs.id]
    assert [(p[0], p[1]) for p in refused(lambda: booking_type(s, ws, "Use", resource_type_ids=wanted))] == [
        ("reference.not_found", ("resource_type_ids", 1)),
        ("reference.not_found", ("resource_type_ids", 2)),
    ]


def test_a_listed_type_deleted_since_doesnt_stop_other_changes(s: SchedulerSession) -> None:
    ws, device, _ = rooms(s)
    gone = resource_type(s, "Gone")
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id, gone.id])
    s.resource_types.delete(gone.id)
    sent = BookingTypePatch(name="Used", resource_type_ids=use.resource_type_ids)
    assert s.booking_types.update(use.id, sent).name == "Used"


def test_a_copy_keeps_the_list(s: SchedulerSession) -> None:
    ws, device, _ = rooms(s)
    use = booking_type(s, ws, "Use", resource_type_ids=[device.resource_type_id], kind="course", prototype=True)
    assert s.booking_types.copy(use.id, BookingTypeCopyIn(name="Use 2")).resource_type_ids == [device.resource_type_id]
