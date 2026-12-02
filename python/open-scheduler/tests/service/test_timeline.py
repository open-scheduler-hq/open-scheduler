"""The timeline: one call with the tree, records and busy blocks from other workspaces (spec §5.3)."""

from decimal import Decimal

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.service import SchedulerSession

from .build import alloc, at, book, booking_type, issue_codes, place, resource, resource_type, workspace

WARN = OnConflict.WARN


def test_timeline_contents_and_busy_blocks(s: SchedulerSession) -> None:
    ws, teaching = workspace(s, "Lab"), workspace(s, "Teaching")
    device, person = resource_type(s, "Device"), resource_type(s, "Person")
    group = place(s, ws, "Room 1")
    scope = resource(s, "Microscope", type_=device, capacity=2)
    place(s, ws, scope, parent=group)
    resource(s, "Not in this tree", type_=person)
    place(s, teaching, scope)

    own_type = booking_type(s, ws, on_conflict=WARN)
    inside = book(s, own_type, at(9), at(10), alloc(scope, 1))
    book(s, own_type, at(20), at(21), alloc(scope, 1))  # outside the window

    shared = booking_type(s, teaching, "Course", on_conflict=WARN)
    local = booking_type(s, teaching, "Local", blocks=Blocks.WORKSPACE, on_conflict=WARN)
    everywhere = booking_type(s, teaching, "Service", blocks=Blocks.EVERYWHERE, on_conflict=WARN)
    book(s, shared, at(9), at(11), alloc(scope, 1), description="secret", fields={})
    book(s, shared, at(10), at(12), alloc(scope, Decimal("0.5")))
    book(s, local, at(8), at(18), alloc(scope, 2))  # blocks only its own workspace: never shown here
    book(s, everywhere, at(12), at(13), alloc(scope, 1))
    book(s, shared, at(13), at(15), alloc(scope, 1))

    timeline = s.timeline(ws.id, start=at(8), end=at(14))
    assert timeline.workspace.id == ws.id
    assert {n.label or str(n.resource_id) for n in timeline.nodes} == {"Room 1", str(scope.id)}
    assert [r.id for r in timeline.resources] == [scope.id]
    assert [t.id for t in timeline.resource_types] == [device.id]
    assert [t.id for t in timeline.booking_types] == [own_type.id]
    assert [b.id for b in timeline.bookings] == [inside.id]
    assert [(b.start, b.end, b.load) for b in timeline.busy] == [
        (at(9), at(10), Decimal(1)),
        (at(10), at(11), Decimal("1.5")),
        (at(11), at(12), Decimal("0.5")),
        (at(12), at(14), Decimal(1)),  # equal neighbours merged, clipped to the window
    ]
    for block in timeline.busy:
        assert set(block.model_dump()) == {"resource_id", "start", "end", "load"}
        assert block.resource_id == scope.id


def test_full_capacity_bookings_count_with_the_resource_capacity(s: SchedulerSession) -> None:
    ws, other = workspace(s), workspace(s, "Other")
    room = resource(s, "Room", capacity=10)
    place(s, ws, room)
    place(s, other, room)
    book(s, booking_type(s, other), at(9), at(10), room)
    [block] = s.timeline(ws.id, start=at(0), end=at(24)).busy
    assert block.load == Decimal(10)


def test_window_rules(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.timeline(ws.id, start=at(0), end=at(0, day=401))
    assert issue_codes(error.value) == [("time.window_too_large", ("to",))]
    with pytest.raises(ValidationFailed) as error:
        s.timeline(ws.id, start=at(10), end=at(10))
    assert issue_codes(error.value) == [("value.invalid", ("to",))]
    with pytest.raises(NotFound):
        s.timeline(uuid7(), start=at(0), end=at(1))
