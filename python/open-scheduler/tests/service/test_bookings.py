"""Bookings: amounts, validation, the capacity check end to end, versions (spec §2.2, §3, §5.4–5.6)."""

from datetime import UTC, datetime
from decimal import Decimal

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.engine.rules import Granularity, TypeRules
from open_scheduler.errors import Conflict, NotFound, Stale, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.plugins import BookingCheck, Finding, hookimpl
from open_scheduler.schemas import (
    AllocationIn,
    BlockedPeriodIn,
    BookingIn,
    BookingPatch,
    BookingTypePatch,
    ResourceOut,
    ResourcePatch,
    ResourceTypeIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import FULL, OFFICE, alloc, at, book, booking_type, calendar, issue_codes, place, resource, workspace
from .conftest import ALICE

WARN, REJECT = OnConflict.WARN, OnConflict.REJECT
NOTE = FieldDef(key="note", label="Note", type=FieldType.TEXT)
NOTE_REQUIRED = FieldDef(key="note", label="Note", type=FieldType.TEXT, required=True)


def lab(s: SchedulerSession, *names: str, capacity: float = 1, ws: WorkspaceOut | None = None) -> list[ResourceOut]:
    ws = ws or workspace(s)
    items = [resource(s, name, capacity=capacity) for name in names]
    for item in items:
        place(s, ws, item)
    return items


# --- create, amounts, reading -------------------------------------------------------------------------------------


def test_create_and_get(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws, field_defs=[NOTE])
    created = book(s, type_, at(9), at(10), scope, fields={"note": "calibration"}, external_id="b-1")
    assert (created.workspace_id, created.booking_type_id, created.version, created.created_by) == (
        ws.id,
        type_.id,
        1,
        "alice",
    )
    assert (created.start, created.end, created.fields) == (at(9), at(10), {"note": "calibration"})
    assert created.warnings == []
    stored = s.bookings.get(created.id)
    assert created.usage is None  # only dry runs report usage
    assert stored.model_dump() == {
        k: v for k, v in created.model_dump().items() if k not in ("warnings", "usage", "working_time")
    }


def test_amount_omitted_means_type_default_and_null_means_full(s: SchedulerSession) -> None:
    ws = workspace(s)
    alice, bob, carol = lab(s, "Alice", "Bob", "Carol", capacity=100, ws=ws)
    type_ = booking_type(s, ws, default_amount=50, on_conflict=WARN)
    created = book(s, type_, at(9), at(17), AllocationIn(resource_id=alice.id), alloc(bob, FULL), alloc(carol, 20))
    assert [(r.resource_id, r.amount) for r in created.resources] == [
        (alice.id, Decimal(50)),
        (bob.id, None),
        (carol.id, Decimal(20)),
    ]
    full_default = booking_type(s, ws, "Full", default_amount=None)
    second = book(s, full_default, at(18), at(19), AllocationIn(resource_id=alice.id))
    assert second.resources[0].amount is None


def test_list_by_window_and_external_id(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws, on_conflict=WARN)
    early = book(s, type_, at(8), at(9), scope)
    inside = book(s, type_, at(10), at(11), scope, external_id="ext")
    late = book(s, type_, at(12), at(13), scope)
    assert [b.id for b in s.bookings.list(ws.id, start=at(9), end=at(12)).items] == [inside.id]
    assert {b.id for b in s.bookings.list(ws.id, start=at(8, day=-1), end=at(0, day=1)).items} == {
        early.id,
        inside.id,
        late.id,
    }
    assert [b.id for b in s.bookings.list(ws.id, external_id="ext").items] == [inside.id]
    page = s.bookings.list(ws.id, start=at(0), end=at(24), limit=2)
    assert len(page.items) == 2 and page.next_cursor
    with pytest.raises(NotFound):
        s.bookings.list(uuid7(), start=at(0), end=at(1))


def test_list_needs_a_window_or_an_external_id(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as error:
        s.bookings.list(ws.id)
    assert issue_codes(error.value) == [("value.invalid", ("from",))]
    with pytest.raises(ValidationFailed) as error:
        s.bookings.list(ws.id, start=at(0), end=at(0, day=401))
    assert issue_codes(error.value) == [("time.window_too_large", ("to",))]
    s.bookings.list(ws.id, start=at(0), end=at(0, day=400))


# --- validation ---------------------------------------------------------------------------------------------------


def test_end_must_be_after_start(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    with pytest.raises(ValidationFailed) as error:
        book(s, booking_type(s, ws), at(10), at(10), scope)
    assert issue_codes(error.value) == [("booking.end_before_start", ("end",))]


def test_resources_list_rules(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    outsider = resource(s, "Not in this tree")
    type_ = booking_type(s, ws)
    cases = [
        ([], [("booking.no_resources", ("resources",))]),
        ([alloc(scope), alloc(scope)], [("booking.duplicate_resource", ("resources", 1, "resource_id"))]),
        ([alloc(outsider)], [("booking.resource_not_in_workspace", ("resources", 0, "resource_id"))]),
        ([alloc(scope), alloc(uuid7())], [("reference.not_found", ("resources", 1, "resource_id"))]),
    ]
    for allocations, expected in cases:
        with pytest.raises(ValidationFailed) as error:
            s.bookings.create(BookingIn(booking_type_id=type_.id, start=at(9), end=at(10), resources=allocations))
        assert issue_codes(error.value) == expected


def test_unknown_booking_type(s: SchedulerSession) -> None:
    [scope] = lab(s, "Microscope")
    with pytest.raises(ValidationFailed) as error:
        s.bookings.create(BookingIn(booking_type_id=uuid7(), start=at(9), end=at(10), resources=[alloc(scope)]))
    assert issue_codes(error.value) == [("reference.not_found", ("booking_type_id",))]


def test_amount_above_capacity(s: SchedulerSession) -> None:
    ws = workspace(s)
    [alice] = lab(s, "Alice", capacity=100, ws=ws)
    with pytest.raises(ValidationFailed) as error:
        book(s, booking_type(s, ws, on_conflict=REJECT), at(9), at(10), alloc(alice, 120))
    assert issue_codes(error.value) == [("booking.amount_exceeds_capacity", ("resources", 0, "amount"))]
    assert error.value.issues[0].params == {"resource_id": str(alice.id), "amount": 120, "capacity": 100}
    warned = book(s, booking_type(s, ws, "Allocation", on_conflict=WARN), at(9), at(10), alloc(alice, 120))
    assert [w.code for w in warned.warnings] == ["booking.over_capacity"]


def test_fields_are_checked_on_create(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws, field_defs=[NOTE_REQUIRED])
    with pytest.raises(ValidationFailed) as error:
        book(s, type_, at(9), at(10), scope, fields={"other": 1})
    assert sorted(issue_codes(error.value)) == [
        ("field.required", ("fields", "note")),
        ("field.unknown", ("fields", "other")),
    ]


# --- the capacity check end to end (spec §3.4) ---------------------------------------------------------------------


def test_equipment_overlap_is_a_conflict(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope 2", ws=ws)
    type_ = booking_type(s, ws)
    first = book(s, type_, at(9), at(12), scope)
    with pytest.raises(Conflict) as error:
        book(s, type_, at(10), at(13), scope)
    conflict = error.value
    assert conflict.code == "booking.conflict"
    assert conflict.params == {
        "resource_id": str(scope.id),
        "resource_name": "Microscope 2",
        "start": "2026-12-14T10:00:00Z",
        "end": "2026-12-14T12:00:00Z",
        "load": 2,
        "capacity": 1,
    }
    assert conflict.conflicts == [
        {
            "resource_id": str(scope.id),
            "start": "2026-12-14T10:00:00Z",
            "end": "2026-12-14T12:00:00Z",
            "load": 2,
            "capacity": 1,
            "reject": True,
            "booking_ids": [str(first.id)],
            "private": 0,
            "other_workspaces": 0,
        }
    ]
    assert len(s.bookings.list(ws.id, start=at(0), end=at(24)).items) == 1


def test_touching_bookings_do_not_conflict(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws)
    book(s, type_, at(9), at(10), scope)
    book(s, type_, at(10), at(11), scope)
    book(s, type_, at(8), at(9), scope)


def test_quantity_ten_fit_the_eleventh_is_rejected(s: SchedulerSession) -> None:
    ws = workspace(s)
    [laptops] = lab(s, "Laptops", capacity=10, ws=ws)
    type_ = booking_type(s, ws, default_amount=1)
    for _ in range(10):
        book(s, type_, at(9), at(17), AllocationIn(resource_id=laptops.id))
    with pytest.raises(Conflict):
        book(s, type_, at(9), at(17), AllocationIn(resource_id=laptops.id))


def test_maintenance_blocks_every_workspace(s: SchedulerSession) -> None:
    """Ids in conflicts follow viewing, not workspaces (M3 spec §4.4): without hooks everything may be viewed, so the
    other workspace's booking is listed (M1 counted it in `other_workspaces`)."""
    facility, teaching = workspace(s, "Facility"), workspace(s, "Teaching")
    [scope] = lab(s, "Microscope", ws=facility)
    place(s, teaching, scope)
    maintenance = booking_type(s, facility, "Maintenance", blocks=Blocks.EVERYWHERE)
    service = book(s, maintenance, at(8), at(18), scope)
    with pytest.raises(Conflict) as error:
        book(s, booking_type(s, teaching, on_conflict=WARN), at(9), at(10), scope)
    [overflow] = error.value.conflicts
    found = (overflow["booking_ids"], overflow["private"], overflow["other_workspaces"], overflow["reject"])
    assert found == ([str(service.id)], 0, 0, True)


def test_staffing_over_allocation_is_saved_with_a_warning(s: SchedulerSession) -> None:
    ws = workspace(s, "Projects")
    [alice] = lab(s, "Alice", capacity=100, ws=ws)
    type_ = booking_type(s, ws, "Allocation", on_conflict=WARN)
    assert book(s, type_, at(0), at(0, day=5), alloc(alice, 60)).warnings == []
    second = book(s, type_, at(0), at(0, day=5), alloc(alice, 60))
    assert [w.model_dump() for w in second.warnings] == [
        {
            "code": "booking.over_capacity",
            "params": {
                "resource_id": str(alice.id),
                "resource_name": "Alice",
                "start": "2026-12-14T00:00:00Z",
                "end": "2026-12-19T00:00:00Z",
                "load": 120,
                "capacity": 100,
            },
            "overridden": False,
        }
    ]


def test_vacation_over_an_allocation_warns_and_on_call_does_not_touch_projects(s: SchedulerSession) -> None:
    projects, vacation, oncall = workspace(s, "Projects"), workspace(s, "Vacation"), workspace(s, "On-call")
    [alice] = lab(s, "Alice", capacity=100, ws=projects)
    place(s, vacation, alice)
    place(s, oncall, alice)
    allocation = booking_type(s, projects, "Allocation", on_conflict=WARN)
    leave = booking_type(s, vacation, "Vacation", blocks=Blocks.EVERYWHERE, on_conflict=WARN)
    shift = booking_type(s, oncall, "Shift", blocks=Blocks.WORKSPACE, on_conflict=WARN)
    book(s, allocation, at(0), at(0, day=5), alloc(alice, 100))
    assert book(s, shift, at(0), at(0, day=5), alice).warnings == []
    holiday = book(s, leave, at(0, day=1), at(0, day=2), alice)
    assert [(w.code, w.params["load"]) for w in holiday.warnings] == [("booking.over_capacity", 200)]
    later_shift = book(s, shift, at(0, day=1), at(12, day=1), alice)
    assert [w.code for w in later_shift.warnings] == ["booking.over_capacity"]


# --- updates ------------------------------------------------------------------------------------------------------


def test_update_bumps_version_only_on_change(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope, laser = lab(s, "Microscope", "Laser", ws=ws)
    created = book(s, booking_type(s, ws), at(9), at(10), scope)
    moved = s.bookings.update(created.id, BookingPatch(start=at(11), end=at(12)))
    assert (moved.start, moved.end, moved.version) == (at(11), at(12), 2)
    same = s.bookings.update(created.id, BookingPatch(start=at(11), resources=[alloc(scope)]))
    assert same.version == 2
    swapped = s.bookings.update(created.id, BookingPatch(resources=[alloc(laser)]))
    assert ([r.resource_id for r in swapped.resources], swapped.version) == ([laser.id], 3)
    assert s.bookings.get(created.id).version == 3


def test_update_with_an_outdated_version_is_stale(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    created = book(s, booking_type(s, ws), at(9), at(10), scope)
    s.bookings.update(created.id, BookingPatch(start=at(8)), expected_version=1)
    with pytest.raises(Stale):
        s.bookings.update(created.id, BookingPatch(start=at(7)), expected_version=1)
    with pytest.raises(Stale):
        s.bookings.delete(created.id, expected_version=1)
    s.bookings.delete(created.id, expected_version=2)
    with pytest.raises(NotFound):
        s.bookings.get(created.id)


def test_update_into_a_conflict_changes_nothing(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws)
    book(s, type_, at(9), at(10), scope)
    second = book(s, type_, at(10), at(11), scope)
    with pytest.raises(Conflict):
        s.bookings.update(second.id, BookingPatch(start=at(9.5)))
    stored = s.bookings.get(second.id)
    assert (stored.start, stored.version) == (at(10), 1)


def test_shrinking_inside_an_existing_overflow_is_accepted(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", capacity=2, ws=ws)
    type_ = booking_type(s, ws)
    book(s, type_, at(9), at(12), alloc(scope, 1))
    second = book(s, type_, at(9), at(12), alloc(scope, 1))
    s.resources.update(scope.id, ResourcePatch(capacity=Decimal(1)))
    shrunk = s.bookings.update(second.id, BookingPatch(end=at(10)))
    assert [w.code for w in shrunk.warnings] == ["booking.over_capacity"]


def test_lowering_a_capacity_doesnt_lock_the_bookings_above_it(s: SchedulerSession) -> None:
    """Spec §3.6: lowering a capacity doesn't reject existing bookings, so editing them stays possible."""
    ws = workspace(s)
    [room] = lab(s, "Room", capacity=10, ws=ws)
    booked = book(s, booking_type(s, ws, on_conflict=REJECT), at(9), at(12), alloc(room, 5))
    s.resources.update(room.id, ResourcePatch(capacity=Decimal(3)))
    noted = s.bookings.update(booked.id, BookingPatch(description="Bring the projector"))
    assert (noted.description, noted.version) == ("Bring the projector", 2)
    shrunk = s.bookings.update(booked.id, BookingPatch(end=at(11)))  # adds no load
    assert (shrunk.version, [w.code for w in shrunk.warnings]) == (3, ["booking.over_capacity"])


def test_amounts_and_moves_are_still_checked_against_a_lowered_capacity(s: SchedulerSession) -> None:
    ws = workspace(s)
    [room] = lab(s, "Room", capacity=10, ws=ws)
    booked = book(s, booking_type(s, ws, on_conflict=REJECT), at(9), at(12), alloc(room, 5))
    s.resources.update(room.id, ResourcePatch(capacity=Decimal(3)))
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(booked.id, BookingPatch(resources=[alloc(room, 4)]))
    assert issue_codes(error.value) == [("booking.amount_exceeds_capacity", ("resources", 0, "amount"))]
    with pytest.raises(Conflict) as moved:
        s.bookings.update(booked.id, BookingPatch(start=at(13), end=at(14)))  # its 5 lands where it wasn't
    # Nobody else has the room then: the refusal says that it has only 3.
    assert moved.value.code == "booking.conflict"
    assert (moved.value.params["amount"], moved.value.params["capacity"]) == (5, 3)
    assert s.bookings.update(booked.id, BookingPatch(resources=[alloc(room, 3)])).version == 2


def test_an_edit_that_changes_nothing_the_check_reads_runs_no_check(s: SchedulerSession) -> None:
    """Spec §3.3: the check runs when an update changes times, resources, amounts or type."""
    ws = workspace(s, "Projects")
    [alice] = lab(s, "Alice", capacity=100, ws=ws)
    type_ = booking_type(s, ws, "Allocation", on_conflict=WARN)
    book(s, type_, at(0), at(0, day=5), alloc(alice, 60))
    second = book(s, type_, at(0), at(0, day=5), alloc(alice, 60))
    assert [w.code for w in second.warnings] == ["booking.over_capacity"]
    assert s.bookings.update(second.id, BookingPatch(description="Kick-off week")).warnings == []
    moved = s.bookings.update(second.id, BookingPatch(end=at(0, day=4)))
    assert [w.code for w in moved.warnings] == ["booking.over_capacity"]


def test_a_drag_never_fails_on_a_newly_required_field(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    type_ = booking_type(s, ws, field_defs=[NOTE])
    created = book(s, type_, at(9), at(10), scope)
    s.booking_types.update(type_.id, BookingTypePatch(field_defs=[NOTE_REQUIRED]))
    assert s.bookings.update(created.id, BookingPatch(start=at(8), end=at(9))).version == 2
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(created.id, BookingPatch(fields={}))
    assert issue_codes(error.value) == [("field.required", ("fields", "note"))]


def test_type_change_rules(s: SchedulerSession) -> None:
    ws = workspace(s)
    [scope] = lab(s, "Microscope", ws=ws)
    room = FieldDef(key="room", label="Room", type=FieldType.TEXT)
    first = booking_type(s, ws, field_defs=[NOTE, room])
    second = booking_type(s, ws, "Second", field_defs=[room])
    elsewhere = booking_type(s, workspace(s, "Other"))
    created = book(s, first, at(9), at(10), scope, fields={"note": "n", "room": "B12"})
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(created.id, BookingPatch(booking_type_id=elsewhere.id))
    assert issue_codes(error.value) == [("booking.type_other_workspace", ("booking_type_id",))]
    changed = s.bookings.update(created.id, BookingPatch(booking_type_id=second.id))
    assert (changed.booking_type_id, changed.fields) == (second.id, {"room": "B12"})


def test_drag_onto_a_resource_already_in_the_booking_is_refused(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope, laser = lab(s, "Microscope", "Laser", ws=ws)
    created = book(s, booking_type(s, ws), at(9), at(10), scope, laser)
    with pytest.raises(ValidationFailed) as error:
        s.bookings.update(created.id, BookingPatch(resources=[alloc(laser), alloc(laser)]))
    assert issue_codes(error.value) == [("booking.duplicate_resource", ("resources", 1, "resource_id"))]


def test_unknown_booking(s: SchedulerSession) -> None:
    with pytest.raises(NotFound):
        s.bookings.get(uuid7())
    with pytest.raises(NotFound):
        s.bookings.update(uuid7(), BookingPatch(start=at(1)))
    with pytest.raises(NotFound):
        s.bookings.delete(uuid7())


# --- the check a plugin receives (M2 spec §8.2) -------------------------------------------------------------------


def test_plugins_receive_the_whole_check(db: Database) -> None:
    seen: list[BookingCheck] = []

    class Spy:
        OPEN_SCHEDULER_NAME = "spy"
        OPEN_SCHEDULER_REQUIRES = ">=0"

        @hookimpl
        def validate_booking(self, check: BookingCheck) -> list[Finding]:
            seen.append(check)
            return []

    now = datetime(2026, 12, 11, 12, tzinfo=UTC)
    with Scheduler(db, plugins=[Spy()], load_entry_points=False, clock=lambda: now).session("acme", ALICE) as s:
        ws = workspace(s, time_zone="Europe/Berlin")
        office = calendar(s, weeks=[OFFICE])
        people = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))
        alice, robot, bob = resource(s, "Alice", type_=people), resource(s, "Robot"), resource(s, "Bob", type_=people)
        place(s, ws, alice)
        place(s, ws, robot)
        team = place(s, ws, "Team")
        place(s, ws, bob, parent=team)
        type_ = booking_type(s, ws, granularity="minute", minute_step=15)
        for name, start, end, nodes in (
            ("Closing", at(0), at(0, day=1), [team.id]),
            ("Later", at(0, day=3), at(0, day=4), []),
        ):
            s.blocked_periods.create(
                BlockedPeriodIn(workspace_id=ws.id, name=name, start=start, end=end, node_ids=nodes)
            )
        booked = book(s, type_, at(9), at(10), alice, robot)
        s.bookings.update(booked.id, BookingPatch(end=at(11)))
    created, updated = seen
    assert created.stored is None
    assert (created.candidate.booking_type_id, created.candidate.created_by) == (str(type_.id), "alice")
    assert created.booking_type == TypeRules(granularity=Granularity.MINUTE, minute_step=15)
    alice_calendar = created.calendars[str(alice.id)]
    assert alice_calendar is not None and alice_calendar.time_zone == "Europe/Berlin"
    assert created.calendars[str(robot.id)] is None
    assert (created.time_zone, created.now, created.user) == ("Europe/Berlin", now, ALICE)
    assert [(p.name, p.resource_ids) for p in created.blocked_periods] == [("Closing", frozenset({str(bob.id)}))]
    assert updated.stored is not None
    assert (updated.stored.end, updated.candidate.end, updated.candidate.created_by) == (at(10), at(11), "alice")
    assert [(e.id, e.booking_type_id, e.created_by) for e in updated.existing] == [
        (str(booked.id), str(type_.id), "alice")
    ]
