"""Writes follow viewing (M3 spec §4.2, §4.3): nobody changes a booking they may not view, or leaves one they couldn't
view afterwards; private fields keep their stored values for writers who may not see them, and sending one is 422;
answers are redacted like reads."""

import uuid
from collections.abc import Callable, Iterator

import pytest

from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.schemas import BookingIn, BookingOut, BookingPatch, BookingTypePatch, SeriesPatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, at, book, booking_type, issue_codes, place, resource, workspace
from .privacy_build import AGENDA, ROOM, Clinic, Users, decided, hookless, open_clinic
from .series_build import repeat, week
from .test_authorization import ALICE, Recorder

WEEKLY_3 = "FREQ=WEEKLY;COUNT=3"
VIEW_REFUSED = r"^booking\.view is not allowed"
PRIVATE_REFUSED = r"^booking\.view_private is not allowed"
Write = Callable[[], object]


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
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def s(db: Database, hooks: Recorder) -> Iterator[SchedulerSession]:
    with Scheduler(db, hooks, load_entry_points=False).session("acme", ALICE) as session:
        yield session


def refused_fields(write: Write) -> list[tuple[str, tuple[str | int, ...]]]:
    with pytest.raises(ValidationFailed) as refused:
        write()
    return issue_codes(refused.value)


def kinds(hooks: Recorder) -> list[tuple[str, str]]:
    return [(check.action, type(check.target).__name__) for check in hooks.checks]


# --- viewing before acting --------------------------------------------------------------------------------------------


def booking_writes(s: SchedulerSession, id: uuid.UUID) -> list[Write]:
    return [
        lambda: s.bookings.update(id, BookingPatch(description="Flu")),
        lambda: s.bookings.update(id, BookingPatch(description="Flu"), dry_run=True),
        lambda: s.bookings.approve(id),
        lambda: s.bookings.decline(id),
        lambda: s.bookings.cancel(id),
        lambda: s.bookings.delete(id),
    ]


def test_nobody_changes_a_booking_they_may_not_view(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    """Paula plans and Frank administers the workspace, so each may change anyone's bookings and Frank may approve
    them, but neither may view Bob's sick leave: every write is 403 on `booking.view`, before the action's own check
    (spec §3.5)."""
    sick = book(setup, clinic.sick, at(9), at(17), clinic.bob, fields={"note": "flu"})
    for user in ("paula", "frank"):
        for write in booking_writes(as_(user), sick.id):
            with pytest.raises(Forbidden, match=VIEW_REFUSED):
                write()
    assert setup.bookings.get(sick.id).version == sick.version


def test_a_write_may_not_leave_a_booking_its_writer_could_not_view(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Review Focus 3: moving a booking to a private type, or off the rows that make the writer involved, is refused by
    the check on the result, in a dry run too, and nothing changes."""
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris)
    own = book(setup, clinic.sick, at(11), at(12), clinic.paula)  # on Paula's row, so for her: she's involved
    paula = as_("paula")
    attempts = [
        (meeting.id, BookingPatch(booking_type_id=clinic.sick.id)),
        (own.id, BookingPatch(resources=[alloc(clinic.bob)])),  # `booked_for` follows the row to Bob
        (own.id, BookingPatch(resources=[alloc(clinic.bob)], booked_for="bob")),
    ]
    for id, patch in attempts:
        for dry_run in (True, False):
            with pytest.raises(Forbidden, match=VIEW_REFUSED):
                paula.bookings.update(id, patch, dry_run=dry_run)
    assert setup.bookings.get(meeting.id).booking_type_id == clinic.meeting.id
    assert setup.bookings.get(own.id).resources == own.resources
    shared = paula.bookings.update(own.id, BookingPatch(resources=[alloc(clinic.paula), alloc(clinic.bob)]))
    assert len(shared.resources) == 2  # still on her row: she still may view it


def test_nobody_sees_private_fields_by_making_a_booking_theirs(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """The review's finding: Paula plans and Frank administers, so each may book for anyone, but neither may see the
    meeting's agenda. Booking it for themselves, or putting their own row on it, would show it to them: 403, in a dry
    run too, and nothing changes (spec §3.2: no preset short of `owner` sees private data; §4.2). Alice may see private
    data anyway, and a booking without private fields hides nothing."""
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"agenda": "Raise", "room": "4"})
    attempts = [
        ("paula", BookingPatch(booked_for="paula")),
        ("paula", BookingPatch(resources=[alloc(clinic.chris), alloc(clinic.paula)])),
        ("frank", BookingPatch(booked_for="frank")),
    ]
    for user, patch in attempts:
        for dry_run in (True, False):
            with pytest.raises(Forbidden, match=PRIVATE_REFUSED):
                as_(user).bookings.update(meeting.id, patch, dry_run=dry_run)
    stored = setup.bookings.get(meeting.id)
    assert (stored.version, stored.booked_for, len(stored.resources)) == (meeting.version, "chris", 1)
    taken = as_("alice").bookings.update(meeting.id, BookingPatch(booked_for="alice"))
    assert taken.fields == {"agenda": "Raise", "room": "4"}
    leave = book(setup, clinic.leave, at(11), at(12), clinic.chris)
    assert as_("paula").bookings.update(leave.id, BookingPatch(booked_for="paula")).booked_for == "paula"


def test_writes_ask_booking_view_first_and_on_the_result_before_saving(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s, "Lab")
    microscope = resource(s, "Microscope")
    place(s, ws, microscope)
    session = booking_type(s, ws, "Session")
    made = book(s, session, at(9), at(10), microscope)
    hooks.checks.clear()
    s.bookings.update(made.id, BookingPatch(description="Calibration"))
    asked = kinds(hooks)
    assert asked[:2] == [("booking.view", "BookingOut"), ("booking.update", "BookingOut")]
    assert asked[-1] == ("booking.view", "BookingDraft")
    hooks.checks.clear()
    s.bookings.cancel(made.id)
    assert kinds(hooks) == [
        ("booking.view", "BookingOut"),
        ("booking.cancel", "BookingOut"),
        ("booking.view", "BookingOut"),
    ]
    result = hooks.checks[-1].target
    assert isinstance(result, BookingOut) and result.status == "cancelled"
    hooks.checks.clear()
    s.bookings.delete(made.id)
    assert kinds(hooks) == [("booking.view", "BookingOut"), ("booking.delete", "BookingOut")]


def test_creating_asks_booking_view_on_the_draft_and_the_answer_is_redacted(
    s: SchedulerSession, hooks: Recorder
) -> None:
    ws = workspace(s, "Lab")
    microscope = resource(s, "Microscope")
    place(s, ws, microscope)
    session = booking_type(s, ws, "Session", field_defs=[AGENDA, ROOM])
    data = BookingIn(
        booking_type_id=session.id,
        start=at(9),
        end=at(10),
        resources=[alloc(microscope)],
        fields={"agenda": "Calibrate", "room": "B1"},
    )
    hooks.allow = lambda check: check.action != "booking.view"
    for dry_run in (True, False):
        with pytest.raises(Forbidden, match=VIEW_REFUSED):
            s.bookings.create(data, dry_run=dry_run)
    assert ("booking.view", "BookingDraft") in kinds(hooks)
    hooks.allow = lambda check: check.action != "booking.view_private"
    made = s.bookings.create(data)
    assert made.fields == {"room": "B1"}
    hooks.allow = lambda check: True
    assert s.bookings.get(made.id).fields == {"agenda": "Calibrate", "room": "B1"}
    assert [b.id for b in s.bookings.list(ws.id, start=at(0), end=at(24)).items] == [made.id]


def test_a_status_change_asks_booking_view_on_the_result_before_saving(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s, "Lab")
    microscope = resource(s, "Microscope")
    place(s, ws, microscope)
    loan = booking_type(s, ws, "Loan", approval="required")
    made = book(s, loan, at(9), at(10), microscope)

    def allow(check: object) -> bool:
        target = getattr(check, "target", None)
        return not (getattr(check, "action", "") == "booking.view" and getattr(target, "status", "") == "confirmed")

    hooks.allow = allow
    with pytest.raises(Forbidden, match=VIEW_REFUSED):
        s.bookings.approve(made.id)
    hooks.allow = lambda check: True
    assert s.bookings.get(made.id).status == "requested"
    assert [entry.status for entry in s.bookings.history(made.id).items] == ["requested"]


# --- writing fields you can't see -------------------------------------------------------------------------------------


def test_private_fields_keep_their_stored_values_for_a_writer_who_may_not_see_them(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Review Focus 2: Paula may change Chris's meeting but not see its agenda. What she sends replaces the fields but
    the agenda; sending the agenda is 422, even unchanged or empty, in a dry run too; answers leave it out."""
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"agenda": "Raise", "room": "4"})
    paula = as_("paula")
    for sent in ({"agenda": "Raise", "room": "5"}, {"agenda": None}, {"agenda": "Lower"}):
        for dry_run in (True, False):
            write = lambda: paula.bookings.update(meeting.id, BookingPatch(fields=sent), dry_run=dry_run)  # noqa: B023, E731
            assert refused_fields(write) == [("field.private", ("fields", "agenda"))]
    assert paula.bookings.update(meeting.id, BookingPatch(fields={"room": "5"})).fields == {"room": "5"}
    assert setup.bookings.get(meeting.id).fields == {"agenda": "Raise", "room": "5"}
    assert paula.bookings.update(meeting.id, BookingPatch(fields={})).fields == {}
    assert setup.bookings.get(meeting.id).fields == {"agenda": "Raise"}
    chris = as_("chris")  # involved: he may see it, and change it
    assert chris.bookings.update(meeting.id, BookingPatch(fields={"agenda": "Lower"})).fields == {"agenda": "Lower"}
    assert paula.bookings.cancel(meeting.id).fields == {}
    assert setup.bookings.get(meeting.id).fields == {"agenda": "Lower"}


def test_a_type_change_by_a_writer_who_may_not_see_private_fields_keeps_them_private(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """A type where the agenda is public, or isn't a field, would show or drop what Paula may not see: 422. A type
    where it's private too keeps it. Alice may see private data, so she may move it anywhere."""
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"agenda": "Raise", "room": "4"})
    paula = as_("paula")
    for kind in (clinic.event, clinic.leave):
        write = lambda: paula.bookings.update(meeting.id, BookingPatch(booking_type_id=kind.id))  # noqa: B023, E731
        assert refused_fields(write) == [("field.private", ("fields", "agenda"))]
    moved = paula.bookings.update(meeting.id, BookingPatch(booking_type_id=clinic.workshop.id, fields={"room": "6"}))
    assert moved.fields == {"room": "6"}
    assert setup.bookings.get(meeting.id).fields == {"agenda": "Raise", "room": "6"}
    shown = as_("alice").bookings.update(meeting.id, BookingPatch(booking_type_id=clinic.event.id)).fields
    assert shown == {"agenda": "Raise", "room": "6"}


def test_an_empty_required_private_field_doesnt_lock_out_a_writer_who_may_not_see_it(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Deferred finding 019: the agenda was made required after Chris's meeting was booked without one. Paula may not
    see it, nor send it, so it isn't held against her: her change of the room saves, and tells her nothing about the
    agenda. Chris, who may see it, still has to fill it in."""
    meeting = book(setup, clinic.meeting, at(9), at(10), clinic.chris, fields={"room": "4"})
    required = AGENDA.model_copy(update={"required": True})
    setup.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[required, ROOM]))
    paula = as_("paula")
    assert paula.bookings.update(meeting.id, BookingPatch(fields={"room": "5"})).fields == {"room": "5"}
    assert setup.bookings.get(meeting.id).fields == {"room": "5"}
    write = lambda: as_("chris").bookings.update(meeting.id, BookingPatch(fields={"room": "6"}))  # noqa: E731
    assert refused_fields(write) == [("field.required", ("fields", "agenda"))]


def test_an_empty_required_private_field_doesnt_lock_a_writer_out_of_a_series(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """The same on a series' template change and on a new schedule."""
    weekly = repeat(setup, clinic.meeting, week(1), week(1, 10), clinic.chris, rule=WEEKLY_3, fields={"room": "4"})
    required = AGENDA.model_copy(update={"required": True})
    setup.booking_types.update(clinic.meeting.id, BookingTypePatch(field_defs=[required, ROOM]))
    paula = as_("paula")
    answer = paula.series.update(weekly.id, SeriesPatch(fields={"room": "7"}))
    assert [b.fields for b in answer.bookings] == [{"room": "7"}] * 3
    answer = paula.series.update(weekly.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2", fields={"room": "8"}))
    assert answer.fields == {"room": "8"}


# --- series -----------------------------------------------------------------------------------------------------------


def series_writes(s: SchedulerSession, id: uuid.UUID) -> list[Write]:
    return [
        lambda: s.series.update(id, SeriesPatch(description="Rehab")),
        lambda: s.series.update(id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2")),
        lambda: s.series.approve(id),
        lambda: s.series.decline(id),
        lambda: s.series.cancel(id),
        lambda: s.series.delete(id),
    ]


def test_nobody_changes_a_series_they_may_not_view(setup: SchedulerSession, clinic: Clinic, as_: Users) -> None:
    weekly = repeat(setup, clinic.sick, week(1), week(1, 11), clinic.bob, rule=WEEKLY_3, fields={"note": "rehab"})
    for user in ("paula", "frank"):
        for write in series_writes(as_(user), weekly.id):
            with pytest.raises(Forbidden, match=VIEW_REFUSED):
                write()
    assert setup.series.get(weekly.id).version == weekly.version


def test_a_series_change_may_not_leave_it_unviewable_to_its_writer(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Paula's sick leave series is on her row; moving it to Bob's, as a template change or with a new schedule, would
    leave her a series she couldn't view."""
    weekly = repeat(setup, clinic.sick, week(1), week(1, 11), clinic.paula, rule=WEEKLY_3)
    paula = as_("paula")
    to_bob = [alloc(clinic.bob)]
    for patch in (SeriesPatch(resources=to_bob), SeriesPatch(resources=to_bob, rule="FREQ=WEEKLY;COUNT=2")):
        with pytest.raises(Forbidden, match=VIEW_REFUSED):
            paula.series.update(weekly.id, patch)
    assert setup.series.get(weekly.id).resources == weekly.resources


def test_a_member_may_not_repoint_his_own_series_at_someone_else_with_no_occurrence_left(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Part A's finding: the template as it would be saved is asked about too, though no occurrence is left to
    change."""
    bob = as_("bob")
    weekly = repeat(bob, clinic.meeting, week(1), week(1, 10), clinic.bob, rule=WEEKLY_3)
    bob.series.cancel(weekly.id)
    with pytest.raises(Forbidden, match=r"^booking\.update is not allowed"):
        bob.series.update(weekly.id, SeriesPatch(resources=[alloc(clinic.chris)]))
    assert setup.series.get(weekly.id).resources == weekly.resources


def test_a_series_keeps_private_values_for_a_writer_who_may_not_see_them(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Review Focus 2, on a series: the template and each occurrence keep their own stored agenda; sending one is
    422; answers leave it out."""
    weekly = repeat(
        setup, clinic.meeting, week(1), week(1, 10), clinic.chris, rule=WEEKLY_3, fields={"agenda": "Plan", "room": "4"}
    )
    alone = BookingPatch(fields={"agenda": "Special", "room": "4"})
    as_("chris").bookings.update(weekly.bookings[0].id, alone)  # an occurrence changed alone
    paula = as_("paula")
    write = lambda: paula.series.update(weekly.id, SeriesPatch(fields={"agenda": "Plan", "room": "4"}))  # noqa: E731
    assert refused_fields(write) == [("field.private", ("fields", "agenda"))]
    answer = paula.series.update(weekly.id, SeriesPatch(fields={"room": "7"}))
    assert answer.fields == {"room": "7"}
    assert [b.fields for b in answer.bookings] == [{"room": "7"}] * 3
    assert setup.series.get(weekly.id).fields == {"agenda": "Plan", "room": "7"}
    stored = [setup.bookings.get(b.id).fields for b in weekly.bookings]
    assert stored == [{"agenda": "Special", "room": "7"}, *[{"agenda": "Plan", "room": "7"}] * 2]
    cancelled = paula.series.cancel(weekly.id)
    assert (cancelled.fields, [b.fields for b in cancelled.bookings]) == ({"room": "7"}, [{"room": "7"}] * 3)


def test_nobody_sees_a_series_private_fields_by_making_it_theirs(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """The same on a series: as a template change or with a new schedule, the template and every occurrence would show
    the agenda to Paula."""
    weekly = repeat(
        setup, clinic.meeting, week(1), week(1, 10), clinic.chris, rule=WEEKLY_3, fields={"agenda": "Plan", "room": "4"}
    )
    paula = as_("paula")
    for patch in (SeriesPatch(booked_for="paula"), SeriesPatch(booked_for="paula", rule="FREQ=WEEKLY;COUNT=2")):
        with pytest.raises(Forbidden, match=PRIVATE_REFUSED):
            paula.series.update(weekly.id, patch)
    stored = setup.series.get(weekly.id)
    assert (stored.version, stored.booked_for) == (weekly.version, "chris")
    assert [setup.bookings.get(b.id).booked_for for b in weekly.bookings] == ["chris"] * 3


def test_a_new_schedule_keeps_private_values_for_a_writer_who_may_not_see_them(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """The review's finding: a schedule change starts a new series from the template, and its fields follow the rule
    of a template change (spec §4.3): the agenda Paula may not see stays; sending it is 422."""
    weekly = repeat(
        setup, clinic.meeting, week(1), week(1, 10), clinic.chris, rule=WEEKLY_3, fields={"agenda": "Plan", "room": "4"}
    )
    paula = as_("paula")
    sent = {"agenda": "Hacked", "room": "7"}
    write = lambda: paula.series.update(weekly.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2", fields=sent))  # noqa: E731
    assert refused_fields(write) == [("field.private", ("fields", "agenda"))]
    answer = paula.series.update(weekly.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=2", fields={"room": "7"}))
    assert (answer.fields, [b.fields for b in answer.bookings]) == ({"room": "7"}, [{"room": "7"}] * 2)
    assert setup.series.get(answer.id).fields == {"agenda": "Plan", "room": "7"}
    assert [setup.bookings.get(b.id).fields for b in answer.bookings] == [{"agenda": "Plan", "room": "7"}] * 2


def test_creating_a_series_asks_booking_view_on_each_occurrence(s: SchedulerSession, hooks: Recorder) -> None:
    ws = workspace(s, "Lab")
    microscope = resource(s, "Microscope")
    place(s, ws, microscope)
    session = booking_type(s, ws, "Session")
    hooks.allow = lambda check: check.action != "booking.view"
    with pytest.raises(Forbidden, match=VIEW_REFUSED):
        repeat(s, session, week(1), week(1, 11), microscope, rule=WEEKLY_3)
    hooks.allow = lambda check: True
    assert s.series.list(ws.id).items == []
