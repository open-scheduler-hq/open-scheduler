"""Changing, ending and acting on series (M2 spec §7.4). An occurrence has started when its start isn't after now.
A template change updates each requested or confirmed occurrence that hasn't started, in place; a schedule change ends
the series before its next occurrence and starts a new one there; a delete keeps the started occurrences as plain
bookings; the actions act on the occurrences that haven't started. Cancelling or deleting one occurrence excludes it."""

import uuid
from collections.abc import Callable, Iterator
from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest

from open_scheduler.errors import Forbidden, NotFound, SeriesRejected, Stale, ValidationFailed
from open_scheduler.hooks import AuthCheck
from open_scheduler.schemas import (
    BookingOut,
    BookingPatch,
    BookingTypeOut,
    QuotaIn,
    ResourceOut,
    SeriesConflictMode,
    SeriesOut,
    SeriesPatch,
    SeriesWrite,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import alloc, book, booking_type, place, problems, resource
from .series_build import NEW_YORK, Clock, Lab, local, make_lab, repeat, sessions, week
from .test_authorization import ALICE, Recorder, deny

STARTED_TWO = week(3, 8)  # 08:00 on the third Monday: the first two sessions have started


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def scheduler(db: Database, hooks: Recorder, clock: Clock) -> Scheduler:
    return Scheduler(db, hooks, load_entry_points=False, clock=clock)


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@pytest.fixture
def lab(s: SchedulerSession) -> Lab:
    return make_lab(s)


@pytest.fixture
def stage(s: SchedulerSession, lab: Lab) -> ResourceOut:
    """A second resource in the lab."""
    item = resource(s, "Stage")
    place(s, lab.ws, item)
    return item


@pytest.fixture
def training(s: SchedulerSession, lab: Lab) -> BookingTypeOut:
    return booking_type(s, lab.ws, "Training", approval="required")


def occurrences(s: SchedulerSession, lab: Lab, series_id: uuid.UUID) -> dict[datetime, BookingOut]:
    """A series' bookings by `recurrence_id`."""
    items = s.bookings.list(lab.ws.id, series_id=series_id).items
    return {b.recurrence_id: b for b in items if b.recurrence_id is not None}


def as_read(made: SeriesWrite) -> SeriesOut:
    return SeriesOut(**made.model_dump(exclude={"bookings", "skipped"}))


# --- the template -----------------------------------------------------------------------------------------------------


def test_a_template_change_updates_each_occurrence_that_has_not_started(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab)
    s.bookings.cancel(made.bookings[4].id)  # week 5
    s.bookings.update(made.bookings[3].id, BookingPatch(description="Changed alone"))  # week 4
    clock.now = STARTED_TWO
    before = occurrences(s, lab, made.id)
    changed = s.series.update(made.id, SeriesPatch(description="Course 7"))
    after = occurrences(s, lab, made.id)
    future = [week(n) for n in (3, 4, 6, 7, 8, 9, 10)]
    assert [b.recurrence_id for b in changed.bookings] == future
    assert sorted(r for r, b in after.items() if b.description == "Course 7") == future  # week 4 overwritten too
    assert [after[week(n)] for n in (1, 2, 5)] == [before[week(n)] for n in (1, 2, 5)]  # started or cancelled
    assert all((after[r].id, after[r].version) == (before[r].id, before[r].version + 1) for r in future)
    assert all(after[r].status == "confirmed" for r in future)
    assert (changed.id, changed.description, changed.version, changed.skipped) == (made.id, "Course 7", 3, [])
    assert as_read(changed) == s.series.get(made.id)


@pytest.mark.parametrize("mode", ["fail", "skip"])
def test_new_resources_that_conflict_on_one_week(
    s: SchedulerSession, clock: Clock, lab: Lab, stage: ResourceOut, mode: str
) -> None:
    made = sessions(s, lab)
    book(s, lab.session, week(6, 10), week(6, 12), stage)
    clock.now = STARTED_TWO
    before = occurrences(s, lab, made.id)
    patch = SeriesPatch(resources=[alloc(lab.microscope), alloc(stage)], on_conflict=mode)  # pyright: ignore[reportArgumentType]
    both = [(lab.microscope.id, None), (stage.id, None)]
    if mode == "fail":
        with pytest.raises(SeriesRejected) as rejected:
            s.series.update(made.id, patch)
        [week_6] = rejected.value.occurrences
        assert (week_6.recurrence_id, week_6.start, week_6.problem.code) == (week(6), week(6), "booking.conflict")
        assert occurrences(s, lab, made.id) == before
        assert s.series.get(made.id) == as_read(made)
        return
    changed = s.series.update(made.id, patch)
    assert [(o.recurrence_id, o.problem.code) for o in changed.skipped] == [(week(6), "booking.conflict")]
    after = occurrences(s, lab, made.id)
    with_both = [n for n in range(1, 11) if [(r.resource_id, r.amount) for r in after[week(n)].resources] == both]
    assert with_both == [3, 4, 5, 7, 8, 9, 10]
    assert after[week(6)] == before[week(6)]
    assert ([(r.resource_id, r.amount) for r in changed.resources], changed.excluded) == (both, [])


def test_a_confirmed_occurrence_becomes_a_request_when_its_resources_change(
    s: SchedulerSession, lab: Lab, stage: ResourceOut, training: BookingTypeOut
) -> None:
    made = repeat(s, training, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=3", status="confirmed")
    described = s.series.update(made.id, SeriesPatch(description="Course 7"))
    assert [b.status for b in described.bookings] == ["confirmed"] * 3  # nothing the check reads changed
    moved = s.series.update(made.id, SeriesPatch(resources=[alloc(stage)]))
    assert [b.status for b in moved.bookings] == ["requested"] * 3
    assert [h.status for h in s.bookings.history(moved.bookings[0].id).items] == ["confirmed", "requested"]


def test_a_template_change_keeps_an_occurrences_own_type(s: SchedulerSession, lab: Lab, stage: ResourceOut) -> None:
    other = booking_type(s, lab.ws, "Other")
    hours = s.quotas.create(
        QuotaIn(
            workspace_id=lab.ws.id,
            name="Other hours",
            booking_type_ids=[other.id],
            unit="hours",
            per="resource",
            period="year",
            allowance=Decimal(100),
        )
    )

    def used(item: ResourceOut) -> Decimal:
        [balance] = s.quotas.balances(hours.id, day=date(2027, 1, 11), subjects=[str(item.id)]).items
        return balance.used

    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3")
    s.bookings.update(made.bookings[1].id, BookingPatch(booking_type_id=other.id))  # week 2, of a type of its own
    s.series.update(made.id, SeriesPatch(description="Course 7"))
    mine = occurrences(s, lab, made.id)[week(2)]
    assert (mine.booking_type_id, mine.description, used(lab.microscope)) == (other.id, "Course 7", Decimal(2))
    # New resources: the occurrence is checked as a booking of its own type, and its usage moves with it.
    s.series.update(made.id, SeriesPatch(resources=[alloc(stage)]))
    mine = occurrences(s, lab, made.id)[week(2)]
    assert (mine.booking_type_id, [a.resource_id for a in mine.resources]) == (other.id, [stage.id])
    assert (used(lab.microscope), used(stage)) == (Decimal(0), Decimal(2))


def test_a_template_change_checks_the_template_once(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
    elsewhere = resource(s, "Spectrometer")  # not in the lab's tree
    with pytest.raises(ValidationFailed) as refused:
        s.series.update(made.id, SeriesPatch(resources=[alloc(elsewhere)]))
    assert problems(refused.value) == [("booking.resource_not_in_workspace", ("resources", 0, "resource_id"), {})]


# --- the schedule -----------------------------------------------------------------------------------------------------


def test_a_new_rule_ends_the_series_before_its_next_occurrence_and_starts_a_new_one(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;BYDAY=MO;COUNT=10", external_id="course-7")
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;BYDAY=TU;COUNT=8"))
    tuesdays = [week(n) + timedelta(days=1) for n in range(3, 11)]
    assert renewed.id != made.id
    assert [b.start for b in renewed.bookings] == tuesdays
    assert (renewed.start, renewed.rule, renewed.created_by) == (tuesdays[0], "FREQ=WEEKLY;COUNT=8;BYDAY=TU", "alice")
    assert all(b.series_id == renewed.id for b in renewed.bookings)
    old = s.series.get(made.id)
    assert (old.rule, old.version) == ("FREQ=WEEKLY;UNTIL=20270117;BYDAY=MO", 2)
    assert sorted(occurrences(s, lab, made.id)) == [week(1), week(2)]
    for gone in made.bookings[2:]:
        with pytest.raises(NotFound):
            s.bookings.get(gone.id)
    assert (old.external_id, renewed.external_id) == (None, "course-7")  # the id goes on with the series


def test_a_new_time_keeps_the_count_that_remained(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab)
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(start=week(3, 14), end=week(3, 16)))
    assert [(b.start, b.end) for b in renewed.bookings] == [(week(n, 14), week(n, 16)) for n in range(3, 11)]
    assert (renewed.rule, s.series.get(made.id).rule) == ("FREQ=WEEKLY;COUNT=8", "FREQ=WEEKLY;UNTIL=20270117")


def test_a_new_zone_keeps_the_wall_time_from_the_cut(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(time_zone="America/New_York"))
    assert (renewed.time_zone, renewed.rule) == ("America/New_York", "FREQ=WEEKLY;COUNT=2")
    assert [b.start for b in renewed.bookings] == [local(2027, 1, d, 9, tz=NEW_YORK) for d in (18, 25)]
    assert [b.end - b.start for b in renewed.bookings] == [timedelta(hours=2)] * 2


def test_with_nothing_started_the_old_series_goes_away(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3")
    renewed = s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;BYDAY=WE;COUNT=2"))
    with pytest.raises(NotFound):
        s.series.get(made.id)
    assert [b.start for b in renewed.bookings] == [week(n) + timedelta(days=2) for n in (1, 2)]
    listed = s.bookings.list(lab.ws.id, start=week(1), end=week(4)).items
    assert [b.id for b in listed] == [b.id for b in renewed.bookings]
    assert [x.id for x in s.series.list(lab.ws.id).items] == [renewed.id]


def test_declined_and_cancelled_occurrences_stay_with_the_old_series(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    cancelled = s.bookings.cancel(made.bookings[2].id)  # week 3
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;BYDAY=TU;COUNT=2"))
    kept = occurrences(s, lab, made.id)
    assert sorted(kept) == [week(1), week(2), week(3)] and kept[week(3)] == cancelled
    assert len(renewed.bookings) == 2


def test_with_every_occurrence_started_a_new_schedule_needs_a_start(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
    clock.now = week(3)
    with pytest.raises(ValidationFailed) as refused:
        s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;COUNT=3"))
    assert problems(refused.value) == [("series.all_started", ("start",), {})]
    renewed = s.series.update(made.id, SeriesPatch(start=week(5), end=week(5, 11)))
    assert ([b.start for b in renewed.bookings], renewed.rule) == ([week(5), week(6)], "FREQ=WEEKLY;COUNT=2")
    assert s.series.get(made.id).rule == "FREQ=WEEKLY;COUNT=2"  # it had ended already


def test_a_rejected_new_occurrence_with_fail_leaves_the_old_series_as_it_was(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab)
    tuesday = week(5) + timedelta(days=1)
    book(s, lab.session, tuesday, tuesday + timedelta(hours=1), lab.microscope)
    clock.now = STARTED_TWO
    before = occurrences(s, lab, made.id)
    with pytest.raises(SeriesRejected) as rejected:
        s.series.update(made.id, SeriesPatch(rule="FREQ=WEEKLY;BYDAY=TU;COUNT=8"))
    assert [o.start for o in rejected.value.occurrences] == [tuesday]
    assert occurrences(s, lab, made.id) == before
    assert s.series.get(made.id) == as_read(made)
    assert len(s.series.list(lab.ws.id).items) == 1


def test_a_patch_that_repeats_the_stored_schedule_changes_only_the_template(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    clock.now = STARTED_TWO
    whole = SeriesPatch(
        rule="count=4;freq=weekly", start=made.start, end=made.end, time_zone=made.time_zone, description="New"
    )
    changed = s.series.update(made.id, whole)
    assert (changed.id, changed.rule, changed.version) == (made.id, "FREQ=WEEKLY;COUNT=4", 2)
    assert [(b.id, b.description) for b in changed.bookings] == [(b.id, "New") for b in made.bookings[2:]]


@pytest.mark.parametrize("mode", ["fail", "skip"])
def test_an_occurrence_postponed_past_now_keeps_its_place_in_the_pattern(
    s: SchedulerSession, clock: Clock, lab: Lab, mode: SeriesConflictMode
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=6")
    tuesday = timedelta(days=1)
    postponed = s.bookings.update(  # week 1's session, moved to week 5's Tuesday
        made.bookings[0].id, BookingPatch(start=week(5) + tuesday, end=week(5, 11) + tuesday)
    )
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(end=week(1, 10), on_conflict=mode))  # an hour shorter
    assert [(b.start, b.end) for b in renewed.bookings] == [(week(n), week(n, 10)) for n in (3, 4, 5, 6)]
    assert (renewed.rule, s.series.get(made.id).rule) == ("FREQ=WEEKLY;COUNT=4", "FREQ=WEEKLY;UNTIL=20270117")
    kept = occurrences(s, lab, made.id)
    assert sorted(kept) == [week(1), week(2)]
    assert (kept[week(1)].id, kept[week(1)].start, kept[week(1)].version) == (
        postponed.id,
        postponed.start,
        postponed.version,
    )


def test_a_new_schedule_keeps_out_the_dates_taken_out_of_the_old_one(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=6")
    s.bookings.cancel(made.bookings[3].id)  # week 4
    s.bookings.delete(made.bookings[4].id)  # week 5
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(start=week(3, 14), end=week(3, 16)))
    assert [b.start for b in renewed.bookings] == [week(3, 14), week(6, 14)]
    assert (renewed.excluded, renewed.rule) == ([week(4, 14), week(5, 14)], "FREQ=WEEKLY;COUNT=4")


def test_the_series_a_schedule_change_ended_cannot_start_again_from_its_old_occurrences(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=6")
    s.bookings.cancel(made.bookings[4].id)  # week 5: it stays with the old series, after its end
    clock.now = STARTED_TWO
    s.series.update(made.id, SeriesPatch(end=week(1, 10)))
    for stale in (SeriesPatch(end=week(1, 12)), SeriesPatch(rule="FREQ=WEEKLY;COUNT=2", on_conflict="skip")):
        with pytest.raises(ValidationFailed) as refused:
            s.series.update(made.id, stale)  # the old id again, from a stale view
        assert problems(refused.value) == [("series.all_started", ("start",), {})]
    assert len(s.series.list(lab.ws.id).items) == 2


def test_a_new_zone_whose_wall_time_has_passed_needs_a_start(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    clock.now = STARTED_TWO  # 08:00 in Berlin on week 3's Monday, before its 09:00 session
    before = occurrences(s, lab, made.id)
    with pytest.raises(ValidationFailed) as refused:
        s.series.update(made.id, SeriesPatch(time_zone="Asia/Tokyo"))  # 09:00 in Tokyo was 01:00 in Berlin
    assert problems(refused.value) == [("series.start_in_past", ("start",), {})]
    assert occurrences(s, lab, made.id) == before


def test_a_new_end_alone_is_read_against_the_templates_start(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")  # 09:00–11:00
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(end=week(1, 10)))
    assert [(b.start, b.end) for b in renewed.bookings] == [(week(n), week(n, 10)) for n in (3, 4)]
    assert renewed.rule == "FREQ=WEEKLY;COUNT=2"


def test_a_new_start_must_be_in_the_future(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    clock.now = STARTED_TWO
    with pytest.raises(ValidationFailed) as refused:
        s.series.update(made.id, SeriesPatch(start=week(1, 14), end=week(1, 16)))
    assert problems(refused.value) == [("series.start_in_past", ("start",), {})]
    assert s.series.get(made.id) == as_read(made)


def test_a_schedule_change_can_also_change_the_template(s: SchedulerSession, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4", description="Old")
    clock.now = STARTED_TWO
    renewed = s.series.update(made.id, SeriesPatch(start=week(3, 14), end=week(3, 15), description="New"))
    assert [b.description for b in renewed.bookings] == ["New", "New"]
    assert s.series.get(made.id).description == "Old"


# --- ending a series --------------------------------------------------------------------------------------------------


def test_deleting_a_series_keeps_its_started_occurrences_as_plain_bookings(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab)
    s.bookings.cancel(made.bookings[5].id)  # not started: deleted too, whatever its status
    clock.now = STARTED_TWO
    s.series.delete(made.id)
    with pytest.raises(NotFound):
        s.series.get(made.id)
    kept = s.bookings.list(lab.ws.id, start=week(1), end=week(11)).items
    first, second = made.bookings[:2]
    assert [(b.id, b.series_id, b.recurrence_id, b.version) for b in kept] == [
        (first.id, None, None, 2),
        (second.id, None, None, 2),
    ]


# --- actions ----------------------------------------------------------------------------------------------------------


def test_approving_a_series_approves_its_requests_that_have_not_started(
    s: SchedulerSession, clock: Clock, lab: Lab, training: BookingTypeOut
) -> None:
    made = repeat(s, training, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=5")
    s.bookings.decline(made.bookings[3].id)  # week 4
    clock.now = week(2, 8)
    approved = s.series.approve(made.id, "See you there")
    assert [b.recurrence_id for b in approved.bookings] == [week(n) for n in (2, 3, 5)]
    after = occurrences(s, lab, made.id)
    assert [after[week(n)].status for n in range(1, 6)] == [
        "requested",
        "confirmed",
        "confirmed",
        "declined",
        "confirmed",
    ]
    history = s.bookings.history(approved.bookings[0].id).items
    assert [(h.status, h.comment) for h in history] == [("requested", None), ("confirmed", "See you there")]
    assert (approved.version, approved.excluded, approved.skipped) == (2, [], [])


def test_declining_a_series_declines_its_requests_and_excludes_nothing(
    s: SchedulerSession, clock: Clock, lab: Lab, training: BookingTypeOut
) -> None:
    made = repeat(s, training, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=3")
    clock.now = week(2, 8)
    declined = s.series.decline(made.id)
    assert [(b.recurrence_id, b.status) for b in declined.bookings] == [(week(2), "declined"), (week(3), "declined")]
    assert declined.excluded == []


def test_cancelling_a_series_cancels_what_has_not_started_and_excludes_it(
    s: SchedulerSession, clock: Clock, lab: Lab
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    clock.now = week(2, 8)
    cancelled = s.series.cancel(made.id)
    assert [(b.recurrence_id, b.status) for b in cancelled.bookings] == [(week(n), "cancelled") for n in (2, 3, 4)]
    assert cancelled.excluded == [week(2), week(3), week(4)] == s.series.get(made.id).excluded
    assert occurrences(s, lab, made.id)[week(1)].status == "confirmed"


def test_one_forbidden_occurrence_refuses_the_whole_action(s: SchedulerSession, hooks: Recorder, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    before = occurrences(s, lab, made.id)

    def allow(check: AuthCheck) -> bool:
        return not (check.action == "booking.cancel" and getattr(check.target, "start", None) == week(3))

    hooks.allow = allow
    with pytest.raises(Forbidden):
        s.series.cancel(made.id)
    hooks.allow = lambda check: True
    assert occurrences(s, lab, made.id) == before
    assert s.series.get(made.id).version == 1


def test_an_action_with_nothing_to_act_on_changes_nothing(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")  # confirmed: nothing to approve
    approved = s.series.approve(made.id)
    assert (approved.bookings, approved.version) == ([], 1)


# --- one occurrence ---------------------------------------------------------------------------------------------------


def test_cancelling_or_deleting_one_occurrence_excludes_it_from_its_series(
    s: SchedulerSession, lab: Lab, training: BookingTypeOut
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=4")
    s.bookings.cancel(made.bookings[1].id)
    s.bookings.delete(made.bookings[2].id)
    got = s.series.get(made.id)
    assert (got.excluded, got.version) == ([week(2), week(3)], 3)
    s.bookings.update(made.bookings[3].id, BookingPatch(description="Changed alone"))
    s.bookings.delete(made.bookings[1].id)  # already excluded: the series doesn't change
    got = s.series.get(made.id)
    assert (got.excluded, got.version) == ([week(2), week(3)], 3)
    requests = repeat(s, training, week(6), week(6, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=2")
    s.bookings.approve(requests.bookings[0].id)
    s.bookings.decline(requests.bookings[1].id)
    assert (s.series.get(requests.id).version, s.series.get(requests.id).excluded) == (1, [])


# --- versions and permissions -----------------------------------------------------------------------------------------

WRITES: dict[str, Callable[[SchedulerSession, SeriesWrite, int | None], object]] = {
    "update": lambda s, made, v: s.series.update(made.id, SeriesPatch(description="x"), expected_version=v),
    "delete": lambda s, made, v: s.series.delete(made.id, expected_version=v),
    "approve": lambda s, made, v: s.series.approve(made.id, expected_version=v),
    "decline": lambda s, made, v: s.series.decline(made.id, expected_version=v),
    "cancel": lambda s, made, v: s.series.cancel(made.id, expected_version=v),
}


@pytest.mark.parametrize("write", list(WRITES))
def test_a_stale_version_is_412_for_every_series_write(s: SchedulerSession, lab: Lab, write: str) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
    with pytest.raises(Stale) as stale:
        WRITES[write](s, made, 2)
    assert stale.value.code == "series.stale"
    assert s.series.get(made.id) == as_read(made)
    WRITES[write](s, made, 1)


@pytest.mark.parametrize(
    ("write", "action"),
    [
        ("update", "booking.update"),
        ("delete", "booking.delete"),
        ("approve", "booking.approve"),
        ("decline", "booking.approve"),
        ("cancel", "booking.cancel"),
    ],
)
def test_every_series_write_needs_its_permission_even_with_nothing_left_to_touch(
    s: SchedulerSession, hooks: Recorder, clock: Clock, lab: Lab, write: str, action: str
) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
    clock.now = week(3)  # every occurrence has started
    deny(hooks, action)
    with pytest.raises(Forbidden):
        WRITES[write](s, made, None)


def test_each_changed_occurrence_is_authorized(s: SchedulerSession, hooks: Recorder, clock: Clock, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3")
    clock.now = week(2, 8)

    def allow(check: AuthCheck) -> bool:
        return not (check.action == "booking.update" and getattr(check.target, "start", None) == week(3))

    hooks.allow = allow
    with pytest.raises(Forbidden):
        s.series.update(made.id, SeriesPatch(description="x"))
    hooks.allow = lambda check: True
    assert s.series.get(made.id) == as_read(made)


def test_a_series_of_another_tenant_is_not_found(scheduler: Scheduler, s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=1")
    with scheduler.session("globex", ALICE) as other:
        for write in WRITES.values():
            with pytest.raises(NotFound):
                write(other, made, None)
