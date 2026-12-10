"""Archived booking types (M8 spec §7.3; part F plan decision 8a): no new bookings, series, reschedules or moves to
one; what's stored stays readable, editable and counted."""

from datetime import timedelta
from decimal import Decimal

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import BookingIn, BookingPatch, BookingTypePatch, QuotaIn, SeriesPatch
from open_scheduler.service import SchedulerSession

from .build import alloc, at, book, booking_type, issue_codes, place, resource, workspace
from .series_build import repeat, week

ARCHIVED = [("booking_type.archived", ("booking_type_id",))]


class Projects:
    def __init__(self, s: SchedulerSession) -> None:
        self.ws = workspace(s, "Projects", time_zone="Europe/Berlin")
        self.alice = resource(s, "Alice")
        place(s, self.ws, self.alice)
        self.apollo = booking_type(s, self.ws, "Apollo")
        self.zephyr = booking_type(s, self.ws, "Zephyr")


@pytest.fixture
def p(s: SchedulerSession) -> Projects:
    return Projects(s)


def archive(s: SchedulerSession, type_id: object) -> None:
    s.booking_types.update(type_id, BookingTypePatch(archived=True))  # type: ignore[arg-type]


def test_a_new_booking_and_a_dry_run_are_refused(s: SchedulerSession, p: Projects) -> None:
    archive(s, p.apollo.id)
    with pytest.raises(ValidationFailed) as refused:
        book(s, p.apollo, at(9), at(12), p.alice)
    assert issue_codes(refused.value) == ARCHIVED
    body = BookingIn(booking_type_id=p.apollo.id, start=at(9), end=at(12), resources=[alloc(p.alice)])
    with pytest.raises(ValidationFailed):
        s.bookings.create(body, dry_run=True)


def test_moving_a_booking_to_one_is_refused(s: SchedulerSession, p: Projects) -> None:
    made = book(s, p.zephyr, at(9), at(12), p.alice)
    archive(s, p.apollo.id)
    with pytest.raises(ValidationFailed) as refused:
        s.bookings.update(made.id, BookingPatch(booking_type_id=p.apollo.id))
    assert issue_codes(refused.value) == ARCHIVED


def test_what_is_stored_stays(s: SchedulerSession, p: Projects) -> None:
    s.quotas.create(
        QuotaIn(
            workspace_id=p.ws.id,
            name="Two",
            booking_type_ids=[p.apollo.id],
            unit="bookings",
            per="workspace",
            period="none",
            allowance=Decimal(1),
        )
    )
    made = book(s, p.apollo, at(9), at(12), p.alice)
    archive(s, p.apollo.id)
    assert s.bookings.get(made.id).booking_type_id == p.apollo.id
    edited = s.bookings.update(made.id, BookingPatch(description="Late return", end=at(14)))
    assert (edited.description, edited.end) == ("Late return", at(14))
    same = s.bookings.update(made.id, BookingPatch(booking_type_id=p.apollo.id, description="Again"))
    assert same.description == "Again"
    s.booking_types.update(p.apollo.id, BookingTypePatch(archived=False))
    with pytest.raises(ValidationFailed) as quota:  # its usage still counts
        book(s, p.apollo, at(15), at(16), p.alice)
    assert [code for code, _ in issue_codes(quota.value)] == ["quota.exceeded"]


def test_a_series_and_its_reschedule_are_refused(s: SchedulerSession, p: Projects) -> None:
    made = repeat(s, p.apollo, week(1), week(1) + timedelta(hours=2), p.alice, rule="FREQ=WEEKLY;COUNT=3")
    archive(s, p.apollo.id)
    with pytest.raises(ValidationFailed) as refused:
        repeat(s, p.apollo, week(6), week(6) + timedelta(hours=2), p.alice)
    assert issue_codes(refused.value) == ARCHIVED
    with pytest.raises(ValidationFailed) as moved:
        s.series.update(made.id, SeriesPatch(start=week(1) + timedelta(hours=1), end=week(1) + timedelta(hours=3)))
    assert issue_codes(moved.value) == ARCHIVED
    described = s.series.update(made.id, SeriesPatch(description="Wrap-up"))  # a template edit keeps the type
    assert described.description == "Wrap-up"
