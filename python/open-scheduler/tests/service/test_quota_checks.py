"""Bookings against quotas (M2 spec §6.4): "Annual leave" is 25 days a year per resource, in a Berlin office."""

from datetime import date, timedelta
from decimal import Decimal

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import BookingIn, BookingPatch, BookingTypePatch, QuotaGrantIn
from open_scheduler.service import SchedulerSession

from .build import alloc, problems
from .quota_build import Office, annual_leave, balance_of, days_off, make_office, midnight


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


JAN_4 = date(2027, 1, 4)  # a Monday


def full_year(s: SchedulerSession, office: Office, year: int = 2027) -> None:
    """Alice uses the year's 25 days: 24 from its first Monday (to the Thursday 4½ weeks later), then the first
    Monday of March."""
    first = _monday_after(date(year, 1, 1))
    days_off(s, office, office.alice, first, first + timedelta(days=31))
    days_off(s, office, office.alice, _monday_after(date(year, 3, 1)))


def _monday_after(day: date) -> date:
    return day + timedelta(days=-day.weekday() % 7)


def test_a_request_beyond_what_is_left_is_refused(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    full_year(s, office)
    with pytest.raises(ValidationFailed) as refused:
        days_off(s, office, office.alice, date(2027, 6, 7))
    alice = str(office.alice.id)
    assert problems(refused.value) == [
        (
            "quota.exceeded",
            ("resources", 0),
            {
                "quota_id": str(quota.id),
                "name": "Annual leave",
                "subject": alice,
                "unit": "days",
                "period_start": "2027-01-01",
                "period_end": "2027-12-31",
                "available": 25,
                "used": 26,
                "resource_id": alice,
                "resource_name": "Alice",
            },
        )
    ]
    assert days_off(s, office, office.bob, date(2027, 6, 7)).warnings == []  # Bob has room


def test_with_warn_it_is_saved_with_a_warning(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office, on_exceed="warn")
    full_year(s, office)
    saved = days_off(s, office, office.alice, date(2027, 6, 7))
    assert [(w.code, w.params["used"], w.params["resource_name"]) for w in saved.warnings] == [
        ("quota.exceeded", 26, "Alice")
    ]
    assert s.bookings.get(saved.id).status == "confirmed"


def test_moving_within_a_full_year_is_fine(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office)
    full_year(s, office)
    [*_, march] = s.bookings.list(office.ws.id, statuses=["confirmed"]).items
    moved = s.bookings.update(march.id, BookingPatch(start=midnight(date(2027, 3, 2)), end=midnight(date(2027, 3, 3))))
    assert moved.warnings == []


def test_moving_from_a_full_year_into_another_full_year_is_refused(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office)
    full_year(s, office, 2027)
    full_year(s, office, 2028)
    [*_, march] = [b for b in s.bookings.list(office.ws.id, statuses=["confirmed"]).items if b.start.year == 2027]
    later = date(2028, 6, 5)
    with pytest.raises(ValidationFailed) as refused:
        s.bookings.update(march.id, BookingPatch(start=midnight(later), end=midnight(later + timedelta(days=1))))
    [(code, _, params)] = problems(refused.value)
    assert (code, params["period_start"], params["used"]) == ("quota.exceeded", "2028-01-01", 26)


def test_declining_or_cancelling_frees_the_days(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office)
    s.booking_types.update(office.vacation.id, BookingTypePatch(approval="required"))
    full_year(s, office)
    with pytest.raises(ValidationFailed):
        days_off(s, office, office.alice, date(2027, 6, 7))
    [first, march] = s.bookings.list(office.ws.id, statuses=["requested"]).items
    s.bookings.decline(march.id)
    days_off(s, office, office.alice, date(2027, 6, 7))
    with pytest.raises(ValidationFailed):
        days_off(s, office, office.alice, date(2027, 6, 8))
    s.bookings.cancel(first.id)
    assert days_off(s, office, office.alice, date(2027, 6, 8), date(2027, 6, 11)).warnings == []


def test_per_user_counts_the_creator_over_every_resource(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office, name="Bookings by me", per="user", allowance=Decimal(2))
    days_off(s, office, office.alice, JAN_4)
    days_off(s, office, office.bob, JAN_4)
    with pytest.raises(ValidationFailed) as refused:
        days_off(s, office, office.chris, JAN_4)
    [(code, path, params)] = problems(refused.value)
    assert (code, path, params["subject"], params["used"]) == ("quota.exceeded", (), "alice", 3)
    assert "resource_id" not in params


def test_per_workspace_counts_everyone_together(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office, name="Bookings a month", per="workspace", unit="bookings", period="month", allowance=2)
    days_off(s, office, office.alice, JAN_4)
    days_off(s, office, office.bob, JAN_4, date(2027, 1, 8))
    with pytest.raises(ValidationFailed) as refused:
        days_off(s, office, office.chris, date(2027, 1, 31))
    [(code, path, params)] = problems(refused.value)
    assert (code, path, params["subject"], params["used"]) == ("quota.exceeded", (), "", 3)
    assert (params["period_start"], params["period_end"], params["unit"]) == ("2027-01-01", "2027-01-31", "bookings")
    days_off(s, office, office.chris, date(2027, 2, 1))  # a new month


def test_hours_count_elapsed_time(s: SchedulerSession, office: Office) -> None:
    annual_leave(s, office, name="Hours a week", unit="hours", period="week", allowance=10)
    start = midnight(JAN_4)
    s.bookings.create(
        BookingIn(
            booking_type_id=office.vacation.id,
            start=start + timedelta(hours=9),
            end=start + timedelta(hours=17),
            resources=[alloc(office.alice)],
        )
    )
    with pytest.raises(ValidationFailed) as refused:
        s.bookings.create(
            BookingIn(
                booking_type_id=office.vacation.id,
                start=start + timedelta(days=1, hours=9),
                end=start + timedelta(days=1, hours=12),
                resources=[alloc(office.alice)],
            )
        )
    [(_, _, params)] = problems(refused.value)
    assert (params["used"], params["available"], params["period_start"]) == (11, 10, "2027-01-04")


def test_a_grant_added_later_counts_for_earlier_dates(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, on_exceed="warn", allowance=1)
    days_off(s, office, office.alice, JAN_4)
    assert days_off(s, office, office.alice, date(2027, 1, 5)).warnings != []
    assert balance_of(s, quota, office.alice, JAN_4).remaining == Decimal(-1)
    s.quota_grants.create(
        quota.id,
        QuotaGrantIn.model_validate({"subject": str(office.alice.id), "amount": 1, "valid_from": "2027-01-01"}),
    )
    assert balance_of(s, quota, office.alice, JAN_4).remaining == Decimal(0)


def test_dry_runs_answer_the_usage_per_quota_subject_and_period(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    data = BookingIn(
        booking_type_id=office.vacation.id,
        start=midnight(date(2027, 12, 30)),
        end=midnight(date(2028, 1, 6)),
        resources=[alloc(office.alice)],
    )
    answer = s.bookings.create(data, dry_run=True)
    alice = str(office.alice.id)
    assert [u.model_dump(mode="json") for u in answer.usage or []] == [
        {
            "quota_id": str(quota.id),
            "subject": alice,
            "subject_name": None,
            "period_start": "2027-01-01",
            "period_end": "2027-12-31",
            "amount": 2,
            "remaining": 23,
        },
        {
            "quota_id": str(quota.id),
            "subject": alice,
            "subject_name": None,
            "period_start": "2028-01-01",
            "period_end": "2028-12-31",
            "amount": 3,
            "remaining": 22,
        },
    ]
    assert s.bookings.list(office.ws.id, statuses=["confirmed"]).items == []
    saved = s.bookings.create(data)
    unchanged = s.bookings.update(saved.id, BookingPatch(description="Skiing"), dry_run=True)
    assert unchanged.usage == answer.usage  # nothing checked: the stored usage, counted once in what's left
    moved = s.bookings.update(saved.id, BookingPatch(end=midnight(date(2028, 1, 5))), dry_run=True)
    assert [(u.amount, u.remaining) for u in moved.usage or []] == [
        (Decimal(2), Decimal(23)),
        (Decimal(2), Decimal(23)),
    ]
    assert balance_of(s, quota, office.alice, date(2028, 1, 1)).used == Decimal(3)
