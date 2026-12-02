"""ISO 8601 durations, added the way calendars do (spec §2.2)."""

from datetime import UTC, datetime, timedelta

import pytest
from hypothesis import assume, given
from hypothesis import strategies as st

from open_scheduler.engine.durations import Duration, add_duration, not_longer, parse_duration
from open_scheduler.engine.localtime import to_utc, zone

BERLIN = zone("Europe/Berlin")
ZONES = ("UTC", "Europe/Berlin", "America/New_York", "America/Santiago", "Australia/Lord_Howe")


def local(t: datetime, name: str = "Europe/Berlin") -> datetime:
    return t.astimezone(zone(name)).replace(tzinfo=None)


def test_every_part_parses() -> None:
    d = parse_duration("P1Y2M3W4DT5H6M7S")
    assert (d.years, d.months, d.weeks, d.days, d.hours, d.minutes, d.seconds) == (1, 2, 3, 4, 5, 6, 7)
    assert d.text == "P1Y2M3W4DT5H6M7S"
    assert d.calendar_part
    assert not parse_duration("PT30M").calendar_part


@pytest.mark.parametrize(
    "text",
    [
        "P",
        "PT",
        "P1",
        "1D",
        "P-1D",
        "P1.5D",
        "PT1H2",
        "P1DT",
        "p1d",
        "P11Y",
        "P3653D",
        "PT1H ",
        " PT1H",
        "P1D1D",
        "PT1S1H",
        "P١D",
        "P" + "1" * 70 + "D",
        "PT87649H",
    ],
)
def test_anything_else_is_refused(text: str) -> None:
    with pytest.raises(ValueError):
        parse_duration(text)


@pytest.mark.parametrize("text", ["P10Y", "P3652D", "PT87648H", "P0D", "PT0S"])
def test_up_to_ten_years_is_accepted(text: str) -> None:
    assert isinstance(parse_duration(text), Duration)


def test_a_day_keeps_the_local_time_across_a_dst_change() -> None:
    start = to_utc(datetime(2027, 3, 27, 9, 0), BERLIN)
    end = add_duration(start, parse_duration("P1D"), BERLIN)
    assert local(end) == datetime(2027, 3, 28, 9, 0)
    assert end - start == timedelta(hours=23)


def test_24_hours_are_elapsed_time() -> None:
    start = to_utc(datetime(2027, 3, 27, 9, 0), BERLIN)
    assert local(add_duration(start, parse_duration("PT24H"), BERLIN)) == datetime(2027, 3, 28, 10, 0)


def test_a_month_from_the_31st_ends_on_the_last_day_of_the_next_month() -> None:
    month = parse_duration("P1M")
    assert local(add_duration(to_utc(datetime(2027, 1, 31, 9), BERLIN), month, BERLIN)) == datetime(2027, 2, 28, 9)
    assert local(add_duration(to_utc(datetime(2028, 1, 31, 9), BERLIN), month, BERLIN)) == datetime(2028, 2, 29, 9)


def test_calendar_parts_come_before_the_elapsed_part() -> None:
    # 2027-03-27 01:30 + P1D = 2027-03-28 01:30, + PT1H = 03:30 (the clocks skip 02:00–03:00).
    start = to_utc(datetime(2027, 3, 27, 1, 30), BERLIN)
    assert local(add_duration(start, parse_duration("P1DT1H"), BERLIN)) == datetime(2027, 3, 28, 3, 30)


def test_a_day_into_a_gap_moves_forward() -> None:
    start = to_utc(datetime(2027, 3, 27, 2, 30), BERLIN)
    assert local(add_duration(start, parse_duration("P1D"), BERLIN)) == datetime(2027, 3, 28, 3, 30)


def test_adding_past_the_year_9999_overflows() -> None:
    with pytest.raises(OverflowError):
        add_duration(datetime(9999, 12, 1, tzinfo=UTC), parse_duration("P1M"), BERLIN)
    with pytest.raises(OverflowError):
        add_duration(datetime(9999, 12, 31, 23, tzinfo=UTC), parse_duration("PT2H"), BERLIN)


def test_not_longer_measures_from_2001() -> None:
    assert not_longer(parse_duration("P1M"), parse_duration("P31D"))
    assert not not_longer(parse_duration("P1M"), parse_duration("P30D"))
    assert not_longer(parse_duration("PT8H"), parse_duration("PT8H"))
    assert not not_longer(parse_duration("P1D"), parse_duration("PT23H"))


instants = st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2030, 12, 31)).map(
    lambda t: t.replace(tzinfo=UTC)
)


@given(st.sampled_from(ZONES), instants, st.integers(0, 1000))
def test_hours_are_exact(name: str, t: datetime, hours: int) -> None:
    assert add_duration(t, parse_duration(f"PT{hours}H"), zone(name)) == t + timedelta(hours=hours)


@given(st.sampled_from(ZONES), instants, st.integers(1, 400))
def test_days_keep_the_wall_clock_time_where_it_exists(name: str, t: datetime, days: int) -> None:
    tz = zone(name)
    target = local(t, name) + timedelta(days=days)
    assume(target.replace(tzinfo=tz).astimezone(UTC).astimezone(tz).replace(tzinfo=None) == target)
    assert local(add_duration(t, parse_duration(f"P{days}D"), tz), name) == target


durations = (
    st.tuples(*(st.integers(0, 3) for _ in range(7))).filter(any).map(lambda p: "P{}Y{}M{}W{}DT{}H{}M{}S".format(*p))
)


@given(st.sampled_from(ZONES), instants, durations)
def test_a_duration_that_is_not_zero_gives_a_later_time(name: str, t: datetime, text: str) -> None:
    assert add_duration(t, parse_duration(text), zone(name)) > t
