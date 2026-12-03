"""Creating and reading series (M2 spec §7.1–§7.3, §7.5): the rule is expanded into bookings, each authorized and
checked like a new booking, in date order, with the earlier ones counting. With `fail` one rejection saves nothing;
with `skip` the rejected ones are left out and excluded."""

from collections.abc import Iterator
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.engine import OnConflict
from open_scheduler.errors import ExternalIdTaken, Forbidden, InUse, NotFound, SeriesRejected, ValidationFailed
from open_scheduler.hooks import AuthCheck
from open_scheduler.schemas import BookingDraft, SeriesOut, WorkingTimeRuleIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Booking, BookingSeries, BookingSeriesResource

from .build import OFFICE, alloc, book, booking_type, calendar, issue_codes, place, problems, resource
from .quota_build import Office, annual_leave, make_office, midnight
from .series_build import NEW_YORK, Clock, Lab, local, make_lab, repeat, series_in, sessions, week
from .test_authorization import ALICE, Recorder, deny


@pytest.fixture
def hooks() -> Recorder:
    return Recorder()


@pytest.fixture
def scheduler(db: Database, hooks: Recorder) -> Scheduler:
    return Scheduler(db, hooks, load_entry_points=False, clock=Clock())


@pytest.fixture
def s(scheduler: Scheduler) -> Iterator[SchedulerSession]:
    with scheduler.session("acme", ALICE) as session:
        yield session


@pytest.fixture
def lab(s: SchedulerSession) -> Lab:
    return make_lab(s)


def nothing_saved(db: Database) -> bool:
    with db.session("acme") as session:
        return (
            all(
                session.scalar(select(func.count()).select_from(model)) == 0
                for model in (BookingSeries, BookingSeriesResource)
            )
            and session.scalar(select(func.count()).select_from(Booking).where(Booking.series_id.is_not(None))) == 0
        )


# --- done when 7 (M2 spec §1.4): a weekly series with one week taken --------------------------------------------------


def test_with_fail_one_taken_week_rejects_the_series_and_saves_nothing(
    db: Database, s: SchedulerSession, lab: Lab
) -> None:
    taken = book(s, lab.session, week(4, 10), week(4, 12), lab.microscope)
    with pytest.raises(SeriesRejected) as rejected:
        sessions(s, lab)
    assert (rejected.value.status, rejected.value.code, rejected.value.params) == (409, "series.rejected", {"count": 1})
    [occurrence] = rejected.value.occurrences
    assert (occurrence.recurrence_id, occurrence.start, occurrence.end) == (week(4), week(4), week(4, 11))
    problem = occurrence.problem
    assert (problem.status, problem.code, problem.errors) == (409, "booking.conflict", None)
    assert problem.params["resource_name"] == "Microscope"
    assert [(c["booking_ids"], c["reject"]) for c in problem.conflicts or []] == [([str(taken.id)], True)]
    assert nothing_saved(db)
    assert s.series.list(lab.ws.id).items == []


def test_with_skip_the_taken_week_is_left_out_and_excluded(s: SchedulerSession, lab: Lab) -> None:
    taken = book(s, lab.session, week(4, 10), week(4, 12), lab.microscope)
    made = sessions(s, lab, on_conflict="skip")
    weeks = (1, 2, 3, 5, 6, 7, 8, 9, 10)
    assert [(b.start, b.end, b.recurrence_id) for b in made.bookings] == [
        (week(n), week(n, 11), week(n)) for n in weeks
    ]
    assert all((b.series_id, b.status, b.created_by) == (made.id, "confirmed", "alice") for b in made.bookings)
    [skipped] = made.skipped
    assert (skipped.recurrence_id, skipped.problem.status, skipped.problem.code) == (week(4), 409, "booking.conflict")
    assert made.excluded == [week(4)] == s.series.get(made.id).excluded
    assert (made.start, made.end, made.version) == (week(1), week(1, 11), 1)
    listed = s.bookings.list(lab.ws.id, start=week(1), end=week(11)).items
    assert sorted(b.id for b in listed) == sorted([taken.id, *(b.id for b in made.bookings)])
    assert [h.status for h in s.bookings.history(made.bookings[0].id).items] == ["confirmed"]


# --- each occurrence is checked with the earlier ones counting --------------------------------------------------------


def test_a_series_that_overlaps_itself_rejects_its_later_occurrence(s: SchedulerSession, lab: Lab) -> None:
    """36-hour sessions every day: the second overlaps the first; the third overlaps only the rejected second."""
    made = repeat(
        s,
        lab.session,
        local(2027, 1, 4, 9),
        local(2027, 1, 5, 21),
        lab.microscope,
        rule="FREQ=DAILY;COUNT=3",
        on_conflict="skip",
    )
    first, third = made.bookings
    assert (first.start, third.start) == (local(2027, 1, 4, 9), local(2027, 1, 6, 9))
    [second] = made.skipped
    assert (second.start, second.end) == (local(2027, 1, 5, 9), local(2027, 1, 6, 21))
    assert [c["booking_ids"] for c in second.problem.conflicts or []] == [[str(first.id)]]


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


def test_a_vacation_series_against_a_quota_counts_its_earlier_occurrences(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office, allowance=Decimal(3))
    made = repeat(
        s,
        office.vacation,
        midnight(date(2027, 1, 4)),
        midnight(date(2027, 1, 5)),
        office.alice,
        rule="FREQ=WEEKLY;COUNT=5",
        on_conflict="skip",
    )
    assert [b.start for b in made.bookings] == [midnight(date(2027, 1, d)) for d in (4, 11, 18)]
    assert [o.start for o in made.skipped] == [midnight(date(2027, 1, d)) for d in (25,)] + [midnight(date(2027, 2, 1))]
    for occurrence in made.skipped:
        problem = occurrence.problem
        assert (problem.status, problem.code, problem.conflicts) == (422, "validation_failed", None)
        [(code, path, params)] = [(e.code, e.path, e.params) for e in problem.errors or []]
        assert (code, path, params["available"], params["used"]) == ("quota.exceeded", ["resources", 0], 3, 4)


def test_a_rule_finding_is_a_422_problem_inside_its_occurrence(s: SchedulerSession, lab: Lab) -> None:
    office_hours = calendar(s, weeks=[OFFICE])
    scope = resource(s, "Scope", calendar_id=office_hours.id)
    place(s, lab.ws, scope)
    staffed = booking_type(s, lab.ws, "Staffed", rules=[WorkingTimeRuleIn(kind="working_time")])
    friday = local(2027, 1, 8, 10)
    made = repeat(s, staffed, friday, friday + timedelta(hours=1), scope, rule="FREQ=DAILY;COUNT=3", on_conflict="skip")
    assert [b.start for b in made.bookings] == [friday]
    assert [(o.start, o.problem.status, o.problem.code) for o in made.skipped] == [
        (friday + timedelta(days=days), 422, "validation_failed") for days in (1, 2)
    ]
    assert all(
        [(e.code, e.path) for e in o.problem.errors or []] == [("booking.outside_working_time", ["resources", 0])]
        for o in made.skipped
    )


@pytest.mark.parametrize("mode", ["fail", "skip"])
def test_a_series_whose_every_occurrence_is_rejected_is_409_in_both_modes(
    db: Database, s: SchedulerSession, lab: Lab, mode: str
) -> None:
    book(s, lab.session, local(2027, 1, 1), local(2027, 2, 1), lab.microscope)  # all of January
    with pytest.raises(SeriesRejected) as rejected:
        sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3", on_conflict=mode)
    assert rejected.value.params == {"count": 3}
    assert [o.start for o in rejected.value.occurrences] == [week(n) for n in (1, 2, 3)]
    assert nothing_saved(db)


def test_warnings_come_per_occurrence(s: SchedulerSession, lab: Lab) -> None:
    shared = booking_type(s, lab.ws, "Shared", on_conflict=OnConflict.WARN)
    book(s, shared, week(2, 10), week(2, 12), lab.microscope)
    made = repeat(s, shared, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=3")
    assert [[w.code for w in b.warnings] for b in made.bookings] == [[], ["booking.over_capacity"], []]
    assert made.skipped == []


# --- problems of the whole request ------------------------------------------------------------------------------------


def test_template_problems_are_one_422_for_the_request(db: Database, s: SchedulerSession, lab: Lab) -> None:
    elsewhere = resource(s, "Spectrometer")  # not in the lab's tree
    with pytest.raises(ValidationFailed) as refused:
        repeat(s, lab.session, week(1), week(1, 11), lab.microscope, elsewhere, alloc(lab.microscope))
    assert issue_codes(refused.value) == [
        ("booking.resource_not_in_workspace", ("resources", 1, "resource_id")),
        ("booking.duplicate_resource", ("resources", 2, "resource_id")),
    ]
    with pytest.raises(ValidationFailed) as too_much:
        repeat(s, lab.session, week(1), week(1, 11), alloc(lab.microscope, 2))
    assert issue_codes(too_much.value) == [("booking.amount_exceeds_capacity", ("resources", 0, "amount"))]
    assert nothing_saved(db)


def test_an_unknown_type_or_resource_is_a_422_reference(s: SchedulerSession, lab: Lab) -> None:
    missing = make_lab(s)  # another lab, whose ids are then gone
    s.workspaces.delete(missing.ws.id)
    s.resources.delete(missing.microscope.id)
    with pytest.raises(ValidationFailed) as refused:
        repeat(s, missing.session, week(1), week(1, 11), missing.microscope)
    assert issue_codes(refused.value) == [
        ("reference.not_found", ("booking_type_id",)),
        ("reference.not_found", ("resources", 0, "resource_id")),
    ]


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        (week(1, 11), week(1, 9), [("booking.end_before_start", ("end",), {})]),
        (week(1), week(1), [("booking.end_before_start", ("end",), {})]),
        (local(1, 1, 3), local(1, 1, 4), [("value.invalid", ("start",), {"reason": "out_of_range"})]),
    ],
)
def test_the_templates_times_are_checked_before_the_rule_is_expanded(
    s: SchedulerSession, lab: Lab, start: Any, end: Any, expected: list[tuple[str, tuple[str, ...], dict[str, Any]]]
) -> None:
    with pytest.raises(ValidationFailed) as refused:
        repeat(s, lab.session, start, end, lab.microscope)
    assert problems(refused.value) == expected


@pytest.mark.parametrize(
    ("rule", "code", "params"),
    [
        ("FREQ=HOURLY;COUNT=2", "series.invalid_rule", {"reason": "invalid_value", "part": "FREQ"}),
        ("FREQ=DAILY;COUNT=2;BYHOUR=9", "series.invalid_rule", {"reason": "unknown_part", "part": "BYHOUR"}),
        ("FREQ=DAILY", "series.invalid_rule", {"reason": "missing_part", "part": "COUNT"}),
        ("FREQ=DAILY;COUNT=501", "series.too_long", {"max_occurrences": 500, "max_years": 3}),
        ("FREQ=YEARLY;COUNT=5", "series.too_long", {"max_occurrences": 500, "max_years": 3}),  # 4 fit in 3 years
        ("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;COUNT=1", "series.empty", {"max_years": 3}),
    ],
)
def test_rule_problems_are_422_at_the_rule(
    db: Database, s: SchedulerSession, lab: Lab, rule: str, code: str, params: dict[str, Any]
) -> None:
    with pytest.raises(ValidationFailed) as refused:
        sessions(s, lab, rule=rule)
    assert problems(refused.value) == [(code, ("rule",), params)]
    assert nothing_saved(db)


def test_the_rule_is_stored_in_capitals_and_in_one_order(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="byday=mo;count=2;freq=weekly")
    assert made.rule == "FREQ=WEEKLY;COUNT=2;BYDAY=MO" == s.series.get(made.id).rule


def test_an_external_id_is_one_per_series(s: SchedulerSession, lab: Lab) -> None:
    sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2", external_id="course-7")
    with pytest.raises(ExternalIdTaken):
        repeat(s, lab.session, week(5), week(5, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=2", external_id="course-7")


# --- authorization ----------------------------------------------------------------------------------------------------


def test_each_occurrence_is_authorized_as_a_new_booking(s: SchedulerSession, hooks: Recorder, lab: Lab) -> None:
    hooks.checks.clear()
    sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3", description="Course", metadata={"room": "B2"})
    drafts = [c.target for c in hooks.checks if c.action == "booking.create"]
    assert all(isinstance(d, BookingDraft) for d in drafts)
    assert [(d.start, d.end, d.status, d.created_by, d.description) for d in drafts if isinstance(d, BookingDraft)] == [
        (week(n), week(n, 11), "confirmed", "alice", "Course") for n in (1, 2, 3)
    ]
    assert "booking.approve" not in {c.action for c in hooks.checks}


@pytest.mark.parametrize("mode", ["fail", "skip"])
def test_a_forbidden_occurrence_is_403_and_nothing_is_saved(
    db: Database, s: SchedulerSession, hooks: Recorder, lab: Lab, mode: str
) -> None:
    def allow(check: AuthCheck) -> bool:
        third = isinstance(check.target, BookingDraft) and check.target.start == week(3)
        return not (check.action == "booking.create" and third)

    hooks.allow = allow
    with pytest.raises(Forbidden):
        sessions(s, lab, on_conflict=mode)
    assert nothing_saved(db)


def test_occurrences_on_a_type_with_approval_are_requests_unless_confirmed_with_permission(
    db: Database, s: SchedulerSession, hooks: Recorder, lab: Lab
) -> None:
    training = booking_type(s, lab.ws, "Training", approval="required")
    requested = repeat(s, training, week(1), week(1, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=2")
    assert [b.status for b in requested.bookings] == ["requested", "requested"]
    hooks.checks.clear()
    confirmed = repeat(
        s, training, week(3), week(3, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=2", status="confirmed"
    )
    assert [b.status for b in confirmed.bookings] == ["confirmed", "confirmed"]
    approvals = [c.target for c in hooks.checks if c.action == "booking.approve"]
    assert [d.start for d in approvals if isinstance(d, BookingDraft)] == [week(3), week(4)]
    deny(hooks, "booking.approve")
    with pytest.raises(Forbidden):
        repeat(s, training, week(5), week(5, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=2", status="confirmed")
    assert len(s.series.list(lab.ws.id).items) == 2


def test_reading_series_needs_view_permission(s: SchedulerSession, hooks: Recorder, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=1")
    deny(hooks, "workspace.view")
    with pytest.raises(Forbidden):
        s.series.get(made.id)
    with pytest.raises(Forbidden):
        s.series.list(lab.ws.id)


def test_another_tenants_series_is_not_found(scheduler: Scheduler, s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=1")
    with scheduler.session("globex", ALICE) as other:
        with pytest.raises(NotFound):
            other.series.get(made.id)
        with pytest.raises(NotFound):
            other.series.list(lab.ws.id)
        with pytest.raises(ValidationFailed):  # the type and resource are acme's
            other.series.create(series_in(lab.session, week(1), week(1, 11), lab.microscope))


# --- times ------------------------------------------------------------------------------------------------------------


def test_the_series_starts_at_its_first_occurrence(s: SchedulerSession, lab: Lab) -> None:
    wednesday = local(2027, 1, 6, 9)
    made = repeat(
        s, lab.session, wednesday, wednesday + timedelta(hours=2), lab.microscope, rule="FREQ=WEEKLY;BYDAY=MO;COUNT=3"
    )
    assert (made.start, made.end) == (local(2027, 1, 11, 9), local(2027, 1, 11, 11))
    assert [b.start for b in made.bookings] == [local(2027, 1, d, 9) for d in (11, 18, 25)]


def test_the_zone_defaults_to_the_workspaces(s: SchedulerSession, lab: Lab) -> None:
    assert sessions(s, lab, rule="FREQ=WEEKLY;COUNT=1").time_zone == "Europe/Berlin"


def test_a_series_in_new_york_keeps_new_york_time_on_a_berlin_workspace(s: SchedulerSession, lab: Lab) -> None:
    """New York moves to summer time on 14 March 2027, Berlin on the 28th: the series follows New York."""
    start = local(2027, 3, 8, 9, tz=NEW_YORK)
    made = repeat(
        s,
        lab.session,
        start,
        start + timedelta(hours=1),
        lab.microscope,
        rule="FREQ=WEEKLY;COUNT=3",
        time_zone="America/New_York",
    )
    assert made.time_zone == "America/New_York"
    assert [(b.start.hour, b.end.hour) for b in made.bookings] == [(14, 15), (13, 14), (13, 14)]


# --- reading ----------------------------------------------------------------------------------------------------------


def test_a_series_reads_back_and_lists_by_external_id(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(
        s, lab, rule="FREQ=WEEKLY;COUNT=2", external_id="course-7", description="Course 7", metadata={"room": "B2"}
    )
    got = s.series.get(made.id)
    assert got == SeriesOut(**made.model_dump(exclude={"bookings", "skipped"}))
    assert (got.workspace_id, got.booking_type_id, got.created_by) == (lab.ws.id, lab.session.id, "alice")
    assert [(r.resource_id, r.amount) for r in got.resources] == [(lab.microscope.id, None)]
    assert (got.description, got.metadata, got.external_id) == ("Course 7", {"room": "B2"}, "course-7")
    assert all((b.description, b.metadata, b.external_id) == ("Course 7", {"room": "B2"}, None) for b in made.bookings)
    other = repeat(s, lab.session, week(5), week(5, 11), lab.microscope, rule="FREQ=WEEKLY;COUNT=1")
    assert [x.id for x in s.series.list(lab.ws.id).items] == [made.id, other.id]
    assert [x.id for x in s.series.list(lab.ws.id, external_id="course-7").items] == [made.id]
    assert s.series.list(lab.ws.id, external_id="other").items == []
    first = s.series.list(lab.ws.id, limit=1)
    assert [x.id for x in first.items] == [made.id]
    assert [x.id for x in s.series.list(lab.ws.id, limit=1, cursor=first.next_cursor).items] == [other.id]
    with pytest.raises(NotFound):
        s.series.get(lab.ws.id)


def test_the_booking_list_filters_by_series(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=3")
    single = book(s, lab.session, week(1, 12), week(1, 13), lab.microscope)
    assert (single.series_id, single.recurrence_id) == (None, None)
    listed = s.bookings.list(lab.ws.id, series_id=made.id).items  # alone, it's enough of a filter
    assert [(b.id, b.series_id, b.recurrence_id) for b in listed] == [(b.id, made.id, b.start) for b in made.bookings]
    in_window = s.bookings.list(lab.ws.id, start=week(1), end=week(2), series_id=made.id).items
    assert [b.id for b in in_window] == [made.bookings[0].id]


# --- deletes ----------------------------------------------------------------------------------------------------------


def test_deleting_a_workspace_deletes_its_series(db: Database, s: SchedulerSession, lab: Lab) -> None:
    sessions(s, lab, rule="FREQ=WEEKLY;COUNT=2")
    s.workspaces.delete(lab.ws.id)
    assert nothing_saved(db)


def test_a_type_or_resource_that_a_series_uses_cant_be_deleted(s: SchedulerSession, lab: Lab) -> None:
    made = sessions(s, lab, rule="FREQ=WEEKLY;COUNT=1")
    s.bookings.delete(made.bookings[0].id)  # no booking is left, and the series still uses both
    with pytest.raises(InUse) as type_in_use:
        s.booking_types.delete(lab.session.id)
    with pytest.raises(InUse) as resource_in_use:
        s.resources.delete(lab.microscope.id)
    assert (type_in_use.value.code, resource_in_use.value.code) == ("booking_type.in_use", "resource.in_use")
