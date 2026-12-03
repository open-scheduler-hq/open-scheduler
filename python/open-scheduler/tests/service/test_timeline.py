"""The timeline: one call with the tree, records and busy blocks from other workspaces (spec §5.3)."""

from collections.abc import Generator
from contextlib import contextmanager
from decimal import Decimal

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import BlockedPeriodIn, BlockedPeriodOut, HolidayRegionIn, ResourceTypeIn, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import (
    OFFICE,
    alloc,
    at,
    book,
    booking_type,
    calendar,
    issue_codes,
    place,
    resource,
    resource_type,
    utc,
    week,
    workspace,
)
from .test_authorization import ALICE, Recorder

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")

WARN = OnConflict.WARN


@contextmanager
def outsider(db: Database, ws: WorkspaceOut) -> Generator[SchedulerSession]:
    """A user who may view only the workspace's own bookings, so other workspaces' show as busy load (M3 spec §4.7)."""
    hooks = Recorder()
    hooks.allow = lambda check: check.action != "booking.view" or check.workspace_id == ws.id
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


def test_timeline_contents_and_busy_blocks(s: SchedulerSession, db: Database) -> None:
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
    course = book(s, shared, at(9), at(11), alloc(scope, 1), description="secret", fields={})
    half = book(s, shared, at(10), at(12), alloc(scope, Decimal("0.5")))
    book(s, local, at(8), at(18), alloc(scope, 2))  # blocks only its own workspace: never shown here
    service = book(s, everywhere, at(12), at(13), alloc(scope, 1))
    later = book(s, shared, at(13), at(15), alloc(scope, 1))

    viewed = s.timeline(ws.id, start=at(8), end=at(14))  # without hooks, everything may be viewed: in detail
    assert ([b.id for b in viewed.others], viewed.busy) == ([course.id, half.id, service.id, later.id], [])
    with outsider(db, ws) as user:
        timeline = user.timeline(ws.id, start=at(8), end=at(14))
    assert timeline.others == []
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


def test_full_capacity_bookings_count_with_the_resource_capacity(s: SchedulerSession, db: Database) -> None:
    ws, other = workspace(s), workspace(s, "Other")
    room = resource(s, "Room", capacity=10)
    place(s, ws, room)
    place(s, other, room)
    book(s, booking_type(s, other), at(9), at(10), room)
    with outsider(db, ws) as user:
        [block] = user.timeline(ws.id, start=at(0), end=at(24)).busy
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


# --- non-working time and blocked periods (M2 spec §10.1) ---------------------------------------------------------


def test_non_working_time_once_per_calendar_clipped_to_the_window(s: SchedulerSession) -> None:
    ws = workspace(s, time_zone="Europe/Berlin")
    office = calendar(s, "Office", weeks=[OFFICE], holidays=[HolidayRegionIn(country="DE", subdivision="BY")])
    night = calendar(s, "Night", weeks=[week(**dict.fromkeys(DAYS, "18:00-24:00"))])
    calendar(s, "Unused")
    people = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))
    alice, carol = resource(s, "Alice", type_=people), resource(s, "Carol", type_=people)
    bob = resource(s, "Bob", type_=people, calendar_id=night.id)
    robot = resource(s, "Robot")  # no calendar: works all the time, so nothing to draw
    for item in (alice, bob, robot, carol):
        place(s, ws, item)
    timeline = s.timeline(ws.id, start=utc(2026, 12, 24, 12), end=utc(2026, 12, 26, 12), locale="de")
    assert [(n.calendar_id, n.start, n.end, n.kind, n.name) for n in timeline.non_working] == [
        (office.id, utc(2026, 12, 24, 16), utc(2026, 12, 24, 23), "off", ""),  # Thursday after 17:00 in Berlin
        (office.id, utc(2026, 12, 24, 23), utc(2026, 12, 25, 23), "holiday", "Erster Weihnachtstag"),
        (office.id, utc(2026, 12, 25, 23), utc(2026, 12, 26, 12), "holiday", "Zweiter Weihnachtstag"),
        (night.id, utc(2026, 12, 24, 12), utc(2026, 12, 24, 17), "off", ""),
        (night.id, utc(2026, 12, 24, 23), utc(2026, 12, 25, 17), "off", ""),
        (night.id, utc(2026, 12, 25, 23), utc(2026, 12, 26, 12), "off", ""),
    ]
    english = s.timeline(ws.id, start=utc(2026, 12, 24, 23), end=utc(2026, 12, 25, 23), locale="en")
    assert [n.name for n in english.non_working if n.calendar_id == office.id] == ["Christmas Day"]


def test_blocked_periods_that_overlap_the_window(s: SchedulerSession) -> None:
    ws = workspace(s)

    def blocked(name: str, start_day: int, end_day: int) -> BlockedPeriodOut:
        return s.blocked_periods.create(
            BlockedPeriodIn(workspace_id=ws.id, name=name, start=at(0, day=start_day), end=at(0, day=end_day))
        )

    inside, before, spanning = blocked("Inside", 1, 2), blocked("Before", -5, 0), blocked("Spanning", -1, 10)
    timeline = s.timeline(ws.id, start=at(0), end=at(0, day=3))
    assert [p.id for p in timeline.blocked_periods] == [spanning.id, inside.id]  # by start; `before` ends at the start
    assert before.id not in [p.id for p in s.timeline(ws.id, start=at(0, day=1), end=at(0, day=2)).blocked_periods]


def test_non_working_time_stops_short_of_the_first_and_last_years(s: SchedulerSession) -> None:
    ws = workspace(s, time_zone="Europe/Berlin")
    office = calendar(s, weeks=[OFFICE])
    alice = resource(s, "Alice", calendar_id=office.id)
    place(s, ws, alice)
    first = s.timeline(ws.id, start=utc(1, 1, 1), end=utc(1, 1, 3))
    assert first.non_working == []
    last = s.timeline(ws.id, start=utc(9998, 12, 30), end=utc(9999, 1, 2))
    assert (last.non_working[0].start, last.non_working[-1].end) == (utc(9998, 12, 30), utc(9998, 12, 31))
