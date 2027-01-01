"""Gantt's dates and times as whole numbers (M12 spec §4.1, §4.3): a day plan's days, a time plan's minutes."""

from datetime import UTC, date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.errors import ValidationFailed
from open_scheduler_products.gantt.units import (
    FIRST_DAY,
    LAST_DAY,
    Unit,
    from_day,
    from_minute,
    number_of,
    shown,
    shown_last_day,
    to_day,
    to_minute,
)

BERLIN = ZoneInfo("Europe/Berlin")


def _refused(call: object) -> tuple[str, list[str | int]]:
    assert isinstance(call, ValidationFailed)
    (issue,) = call.issues
    return issue.code, list(issue.path)


def test_days_follow_one_another_across_years_and_leap_days() -> None:
    assert to_day(date(2028, 3, 1)) - to_day(date(2028, 2, 28)) == 2
    assert to_day(date(2027, 1, 1)) - to_day(date(2026, 12, 31)) == 1


@given(st.dates(FIRST_DAY, LAST_DAY))
def test_a_day_comes_back_as_it_went(day: date) -> None:
    assert from_day(to_day(day)) == day


@given(st.datetimes(datetime(1970, 1, 1), datetime(2199, 12, 31, 23, 55), timezones=st.just(UTC)))
def test_a_time_on_the_step_comes_back_as_it_went(when: datetime) -> None:
    when = when.replace(minute=when.minute - when.minute % 5, second=0, microsecond=0)
    assert from_minute(to_minute(when)) == when


def test_four_hours_across_the_clock_change_are_four_real_hours() -> None:
    start = datetime(2027, 3, 28, 1, 0, tzinfo=BERLIN)
    end = from_minute(to_minute(start) + 240).astimezone(BERLIN)
    assert (end.hour, end.minute) == (6, 0)


def test_the_hour_that_comes_twice_is_two_times() -> None:
    first = datetime(2027, 10, 31, 2, 30, tzinfo=BERLIN)
    assert to_minute(first.replace(fold=1)) - to_minute(first) == 60


def test_a_time_answers_in_utc() -> None:
    assert from_minute(to_minute(datetime(2027, 3, 10, 9, tzinfo=BERLIN))).tzinfo is UTC


@pytest.mark.parametrize("off", [timedelta(minutes=1), timedelta(seconds=1), timedelta(microseconds=1)])
def test_a_time_off_the_five_minute_step_is_refused(off: timedelta) -> None:
    with pytest.raises(ValidationFailed) as refused:
        to_minute(datetime(2027, 3, 10, 9, tzinfo=UTC) + off, path=["start"])
    assert _refused(refused.value) == ("value.invalid", ["start"])


def test_a_time_without_an_offset_is_refused() -> None:
    with pytest.raises(ValidationFailed) as refused:
        to_minute(datetime(2027, 3, 10, 9), path=["start"])
    assert _refused(refused.value) == ("time.missing_offset", ["start"])


def test_the_first_and_the_last_day_are_taken_and_the_next_ones_refused() -> None:
    assert from_day(to_day(date(1970, 1, 1))) == date(1970, 1, 1)
    assert from_day(to_day(date(2199, 12, 31))) == date(2199, 12, 31)
    for day in (date(1969, 12, 31), date(2200, 1, 1)):
        with pytest.raises(ValidationFailed) as refused:
            to_day(day, path=["start"])
        assert _refused(refused.value) == ("value.invalid", ["start"])


def test_the_first_and_the_last_time_are_taken_and_the_next_ones_refused() -> None:
    """The instant counts, whatever offset it is written in; the last one is the exclusive end of the last day."""
    assert to_minute(datetime(1970, 1, 1, tzinfo=UTC)) == 0
    last = datetime(2200, 1, 1, tzinfo=UTC)
    assert from_minute(to_minute(last, end=True)) == last
    assert from_minute(to_minute(last - timedelta(minutes=5))) == last - timedelta(minutes=5)
    far = datetime(1, 1, 1, tzinfo=timezone(timedelta(hours=1)))  # in UTC, before the first year Python knows
    for when in (datetime(1970, 1, 1, 0, 30, tzinfo=BERLIN), last, far):
        with pytest.raises(ValidationFailed) as refused:
            to_minute(when)
        assert _refused(refused.value) == ("value.invalid", [])


def test_the_exclusive_end_of_the_last_day_can_be_shown() -> None:
    assert from_day(to_day(LAST_DAY) + 1) == date(2200, 1, 1)


def test_a_datetime_is_no_day() -> None:
    """It is a `date` to Python: its time would be lost without a word."""
    with pytest.raises(ValidationFailed):
        to_day(datetime(2027, 3, 10, 9, tzinfo=UTC))


@pytest.mark.parametrize(
    ("unit", "text", "answer"),
    [
        ("day", "2027-03-10", "2027-03-10"),
        ("time", "2027-03-10T09:05:00+01:00", "2027-03-10T08:05:00Z"),
        ("time", "2027-03-10T08:05Z", "2027-03-10T08:05:00Z"),
    ],
)
def test_the_apis_texts_are_read_and_shown_in_the_plans_unit(unit: Unit, text: str, answer: str) -> None:
    assert shown(unit, number_of(unit, text, path=["start"])) == answer


@pytest.mark.parametrize(
    ("unit", "text", "code"),
    [
        ("day", "2027-03-10T09:00:00Z", "value.invalid"),  # a time in a day plan
        ("day", "2027-02-30", "value.invalid"),
        ("day", "20270310", "value.invalid"),
        ("day", "2027-W10-3", "value.invalid"),
        ("day", "", "value.invalid"),
        ("day", "1969-12-31", "value.invalid"),
        ("time", "2027-03-10", "value.invalid"),  # a day in a time plan
        ("time", "2027-03-10T09:00:00", "time.missing_offset"),
        ("time", "2027-03-10T09:01:00Z", "value.invalid"),
        ("time", "0001-01-01T00:00:00+01:00", "value.invalid"),
        ("time", "soon", "value.invalid"),
    ],
)
def test_a_text_that_is_no_date_of_the_plans_unit_is_refused(unit: Unit, text: str, code: str) -> None:
    with pytest.raises(ValidationFailed) as refused:
        number_of(unit, text, path=["start"])
    assert _refused(refused.value) == (code, ["start"])


def test_an_exclusive_end_may_be_the_day_after_the_last_one_but_not_the_first_day() -> None:
    assert shown("day", number_of("day", "2200-01-01", path=["end"], end=True)) == "2200-01-01"
    for text in ("1970-01-01", "2200-01-02", "0001-01-01"):
        with pytest.raises(ValidationFailed):
            number_of("day", text, path=["end"], end=True)


def test_a_time_plans_start_and_end_stay_inside_as_a_day_plans_do() -> None:
    first, last = "1970-01-01T00:00:00Z", "2200-01-01T00:00:00Z"
    assert shown("time", number_of("time", first, path=["start"])) == first
    assert shown("time", number_of("time", last, path=["end"], end=True)) == last
    for text, end in ((last, False), (first, True), ("2200-01-01T00:05:00Z", True)):
        with pytest.raises(ValidationFailed) as refused:
            number_of("time", text, path=["at"], end=end)
        assert _refused(refused.value) == ("value.invalid", ["at"])


def test_a_day_plan_names_its_last_day_and_a_time_plan_has_none() -> None:
    assert shown_last_day("day", to_day(date(2027, 3, 19))) == "2027-03-18"
    assert shown_last_day("time", 300) is None
    assert shown("day", None) is None and shown_last_day("day", None) is None
