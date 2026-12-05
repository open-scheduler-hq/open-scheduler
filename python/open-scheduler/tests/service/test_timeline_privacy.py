"""The timeline and privacy (M3 spec §4.7): each active booking of the window shows once, as a booking, a private block,
another workspace's booking, or the load of `busy` (the plan's Review Focus 5).

Bob's day in the team's workspace: his private sick leave (8–12). Chris's: a meeting with a private agenda (9–10) and
his own sick leave (13–17). The lab's bookings on Bob: a training that blocks everywhere (13–14), a course that blocks
shared capacity (15–16) and a lab-only booking (18–20) that no other workspace sees. Chris may view the lab; Bob and
Dana may not."""

import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal

import pytest

from open_scheduler.engine import Blocks
from open_scheduler.schemas import BookingOut, BookingPatch, TimelineOut, WorkspaceOut
from open_scheduler.service import SchedulerSession
from open_scheduler.service.visibility import PRIVATE_BLOCK_NAMESPACE
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, workspace
from .privacy_build import Clinic, Users, decided, hookless, open_clinic
from .test_decide_flows import give


@dataclass
class Day:
    lab: WorkspaceOut
    bob_sick: BookingOut
    chris_sick: BookingOut
    meeting: BookingOut
    training: BookingOut
    course: BookingOut


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    with decided(db) as users:
        yield users


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    return open_clinic(setup)


@pytest.fixture
def day(setup: SchedulerSession, clinic: Clinic) -> Day:
    lab = workspace(setup, "Lab")
    place(setup, lab, clinic.bob)
    give(setup, clinic.presets["viewer"], "chris", lab)
    training = booking_type(setup, lab, "Training", blocks=Blocks.EVERYWHERE, color="#123456")
    course = booking_type(setup, lab, "Course", color="#654321")
    local = booking_type(setup, lab, "Local", blocks=Blocks.WORKSPACE)
    declined = book(setup, clinic.leave, at(9), at(10), clinic.paula)
    setup.bookings.decline(declined.id)
    book(setup, local, at(18), at(20), clinic.bob)
    return Day(
        lab=lab,
        bob_sick=book(setup, clinic.sick, at(8), at(12), clinic.bob),
        chris_sick=book(setup, clinic.sick, at(13), at(17), clinic.chris),
        meeting=book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"agenda": "Pay rises", "room": "R1"}),
        training=book(setup, training, at(13), at(14), clinic.bob),
        course=book(setup, course, at(15), at(16), clinic.bob),
    )


def view(session: SchedulerSession, clinic: Clinic) -> TimelineOut:
    return session.timeline(clinic.ws.id, start=at(0), end=at(24))


def block_id(booking: BookingOut) -> uuid.UUID:
    return uuid.uuid5(PRIVATE_BLOCK_NAMESPACE, str(booking.id))


def ids(items: list[BookingOut]) -> list[uuid.UUID]:
    return [item.id for item in items]


def loads(timeline: TimelineOut) -> list[tuple[uuid.UUID, object, object, Decimal]]:
    return [(b.resource_id, b.start, b.end, b.load) for b in timeline.busy]


def test_each_booking_shows_once_as_what_the_user_may_see(clinic: Clinic, day: Day, as_: Users) -> None:
    chris = view(as_("chris"), clinic)
    assert ids(chris.bookings) == [day.meeting.id, day.chris_sick.id]
    assert [b.id for b in chris.private_bookings] == [block_id(day.bob_sick)]
    assert ids(chris.others) == [day.training.id, day.course.id]
    assert chris.busy == []
    assert set(chris.allowed) == {day.meeting.id, day.chris_sick.id}  # what's listed in `bookings`, nothing else

    bob = view(as_("bob"), clinic)
    assert ids(bob.bookings) == [day.bob_sick.id, day.meeting.id]
    assert [b.id for b in bob.private_bookings] == [block_id(day.chris_sick)]
    assert (bob.others, bob.other_booking_types, bob.other_workspaces) == ([], [], [])
    assert loads(bob) == [(clinic.bob.id, at(13), at(14), Decimal(1)), (clinic.bob.id, at(15), at(16), Decimal(1))]
    assert set(bob.allowed) == {day.bob_sick.id, day.meeting.id}

    dana = view(as_("dana"), clinic)
    assert ids(dana.bookings) == [day.meeting.id]
    assert [b.id for b in dana.private_bookings] == [block_id(day.bob_sick), block_id(day.chris_sick)]
    assert loads(dana) == loads(bob)

    alice = view(as_("alice"), clinic)
    assert ids(alice.bookings) == [day.bob_sick.id, day.meeting.id, day.chris_sick.id]
    assert (alice.private_bookings, alice.busy) == ([], [])
    assert ids(alice.others) == [day.training.id, day.course.id]


def test_the_timeline_says_whose_private_fields_the_user_may_see(
    setup: SchedulerSession, clinic: Clinic, day: Day, as_: Users
) -> None:
    """`view_private` in `allowed`, for bookings of types with private fields alone (M5 spec §3.3), and the user."""
    public = book(setup, clinic.event, at(18), at(19), clinic.alice, fields={"agenda": "Open", "room": "R2"})

    def sees(name: str) -> set[uuid.UUID]:
        timeline = view(as_(name), clinic)
        assert timeline.user.id == name
        return {b.id for b in timeline.bookings if "view_private" in timeline.allowed[b.id]}

    assert sees("bob") == {day.bob_sick.id}  # his own; not Chris's meeting
    assert sees("chris") == {day.meeting.id, day.chris_sick.id}
    assert sees("alice") == {day.bob_sick.id, day.meeting.id, day.chris_sick.id}  # never the event's: none private
    assert sees("dana") == set()
    assert "view_private" not in view(as_("alice"), clinic).allowed[public.id]


def test_bookings_and_others_are_redacted_like_any_booking(clinic: Clinic, day: Day, as_: Users) -> None:
    [meeting] = view(as_("bob"), clinic).bookings[1:]
    assert meeting.fields == {"room": "R1"}  # the agenda is private, and Bob isn't involved
    assert view(as_("chris"), clinic).bookings[0].fields == {"agenda": "Pay rises", "room": "R1"}
    chris = view(as_("chris"), clinic)
    assert [(t.name, t.color, t.workspace_id) for t in chris.other_booking_types] == [
        ("Training", "#123456", day.lab.id),
        ("Course", "#654321", day.lab.id),
    ]
    for kind in chris.other_booking_types:
        assert set(kind.model_dump()) == {"id", "workspace_id", "name", "color"}
    assert [workspace.model_dump() for workspace in chris.other_workspaces] == [{"id": day.lab.id, "name": "Lab"}]


def test_a_private_block_has_exactly_five_keys_and_keeps_its_id(
    setup: SchedulerSession, clinic: Clinic, day: Day, as_: Users
) -> None:
    [block] = view(as_("chris"), clinic).private_bookings
    assert set(block.model_dump()) == {"id", "resources", "start", "end", "label"}
    assert (block.label, block.start, block.end) == ("Absent", at(8), at(12))
    assert [(r.resource_id, r.amount) for r in block.resources] == [(clinic.bob.id, None)]
    assert block.id != day.bob_sick.id
    setup.bookings.update(day.bob_sick.id, BookingPatch(start=at(7)))
    [moved] = view(as_("chris"), clinic).private_bookings
    assert (moved.id, moved.start) == (block.id, at(7))


def test_a_private_type_without_a_label_leaves_the_word_to_the_ui(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    secret = booking_type(setup, clinic.ws, "Therapy", privacy="private")
    book(setup, secret, at(9), at(10), clinic.bob)
    [block] = view(as_("chris"), clinic).private_bookings
    assert block.label == ""


def test_without_hooks_everything_shows_in_detail(setup: SchedulerSession, clinic: Clinic, day: Day) -> None:
    timeline = view(setup, clinic)
    assert ids(timeline.bookings) == [day.bob_sick.id, day.meeting.id, day.chris_sick.id]
    assert ids(timeline.others) == [day.training.id, day.course.id]
    assert (timeline.private_bookings, timeline.busy) == ([], [])


def test_rows_private_fields_show_to_the_user_they_are(clinic: Clinic, as_: Users) -> None:
    rows = {row.name: row.fields for row in view(as_("chris"), clinic).resources}
    assert rows["Chris"] == {"salary": 100, "team": "A"}
    assert rows["Bob"] == {"team": "A"}
