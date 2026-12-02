"""Local wall-clock times in IANA zones (spec §2.1, §2.3)."""

from datetime import UTC, date, datetime, timedelta

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine.localtime import (
    UnknownZone,
    at,
    local_date,
    local_interval,
    local_minute,
    reach,
    to_utc,
    zone,
)

BERLIN = zone("Europe/Berlin")
SANTIAGO = zone("America/Santiago")
ZONES = ("UTC", "Europe/Berlin", "America/New_York", "America/Santiago", "Australia/Lord_Howe")


def test_a_known_zone_loads() -> None:
    assert zone("Europe/Berlin").key == "Europe/Berlin"
    assert zone("UTC").key == "UTC"


@pytest.mark.parametrize(
    "name",
    [
        "Mars/Base",
        "",
        "../etc",
        "/etc/localtime",
        "Europe/Berlin ",
        "x" * 65,
        "Europe",
        "europe/berlin",  # loads on a case-insensitive file system (macOS), not on Linux: refused everywhere
        "EUROPE/BERLIN",
        "utc",
    ],
)
def test_anything_else_is_an_unknown_zone(name: str) -> None:
    with pytest.raises(UnknownZone):
        zone(name)


def test_a_time_inside_a_dst_gap_moves_forward_by_the_gap() -> None:
    # Berlin, 2027-03-28: clocks jump from 02:00 to 03:00, so 02:30 is 03:30.
    assert to_utc(datetime(2027, 3, 28, 2, 30), BERLIN) == datetime(2027, 3, 28, 1, 30, tzinfo=UTC)


def test_a_time_that_occurs_twice_means_the_first() -> None:
    # Berlin, 2027-10-31: clocks go back from 03:00 to 02:00, so 02:30 happens at 00:30Z and at 01:30Z.
    assert to_utc(datetime(2027, 10, 31, 2, 30), BERLIN) == datetime(2027, 10, 31, 0, 30, tzinfo=UTC)


def test_reach_is_the_first_moment_the_clocks_show_a_time() -> None:
    jump = datetime(2027, 3, 28, 1, 0, tzinfo=UTC)  # Berlin's clocks jump from 02:00 to 03:00
    assert reach(datetime(2027, 3, 28, 2, 30), BERLIN) == jump
    assert reach(datetime(2027, 3, 28, 2, 0), BERLIN) == jump
    assert reach(datetime(2027, 3, 28, 3, 0), BERLIN) == jump
    assert reach(datetime(2027, 3, 28, 1, 59), BERLIN) == jump - timedelta(minutes=1)
    assert reach(datetime(2027, 10, 31, 2, 30), BERLIN) == datetime(2027, 10, 31, 0, 30, tzinfo=UTC)
    # Lord Howe's clocks jump half an hour, from 02:00 to 02:30.
    assert reach(datetime(2026, 10, 4, 2, 15), zone("Australia/Lord_Howe")) == datetime(2026, 10, 3, 15, 30, tzinfo=UTC)


def test_an_interval_inside_a_gap_is_empty() -> None:
    assert local_interval(date(2027, 3, 28), 150, 165, BERLIN) is None  # 02:30–02:45
    assert local_interval(date(2027, 3, 28), 120, 180, BERLIN) is None  # 02:00–03:00


def test_an_interval_that_ends_or_starts_inside_a_gap_keeps_the_part_that_exists() -> None:
    jump = datetime(2027, 3, 28, 1, 0, tzinfo=UTC)
    assert local_interval(date(2027, 3, 28), 90, 150, BERLIN) == (jump - timedelta(minutes=30), jump)  # 01:30–02:30
    assert local_interval(date(2027, 3, 28), 150, 195, BERLIN) == (jump, jump + timedelta(minutes=15))  # 02:30–03:15


def test_an_interval_across_the_repeated_hour_includes_it() -> None:
    start, end = local_interval(date(2027, 10, 31), 120, 180, BERLIN) or (None, None)  # 02:00–03:00
    assert (start, end) == (datetime(2027, 10, 31, 0, 0, tzinfo=UTC), datetime(2027, 10, 31, 2, 0, tzinfo=UTC))


def test_minute_1440_is_the_next_days_midnight() -> None:
    day = date(2027, 3, 27)
    assert at(day, 1440, BERLIN) == at(day + timedelta(days=1), 0, BERLIN)
    assert at(day, 9 * 60, BERLIN) == datetime(2027, 3, 27, 8, 0, tzinfo=UTC)


@pytest.mark.parametrize("minute", [-1, 1441])
def test_minutes_outside_the_day_are_refused(minute: int) -> None:
    with pytest.raises(ValueError, match="minute"):
        at(date(2027, 1, 1), minute, BERLIN)


def test_a_day_without_midnight_starts_at_one() -> None:
    # Santiago, 2026-09-06: clocks jump from 00:00 to 01:00.
    start = at(date(2026, 9, 6), 0, SANTIAGO)
    assert start.astimezone(SANTIAGO).replace(tzinfo=None) == datetime(2026, 9, 6, 1, 0)
    assert local_date(start, SANTIAGO) == date(2026, 9, 6)


def test_local_date_and_minute() -> None:
    t = datetime(2027, 3, 27, 23, 30, tzinfo=UTC)  # 00:30 on the 28th in Berlin
    assert local_date(t, BERLIN) == date(2027, 3, 28)
    assert local_minute(t, BERLIN) == (date(2027, 3, 28), 30, True)
    assert local_minute(t + timedelta(seconds=1), BERLIN) == (date(2027, 3, 28), 30, False)


@given(
    st.sampled_from(ZONES),
    st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2030, 12, 31)),
)
def test_a_wall_clock_time_that_exists_round_trips(name: str, naive: datetime) -> None:
    tz = zone(name)
    naive = naive.replace(second=0, microsecond=0)
    back = to_utc(naive, tz).astimezone(tz).replace(tzinfo=None)
    exists = naive.replace(tzinfo=tz).astimezone(UTC).astimezone(tz).replace(tzinfo=None) == naive
    if exists:
        assert back == naive
        assert reach(naive, tz) == to_utc(naive, tz)
    else:
        assert back > naive  # a gap moves the time forward
        jump = reach(naive, tz)
        assert jump <= to_utc(naive, tz)
        assert jump.astimezone(tz).replace(tzinfo=None) > naive  # the clocks skip over it
        assert (jump - timedelta(seconds=1)).astimezone(tz).replace(tzinfo=None) < naive  # just before the jump


@given(
    st.sampled_from(ZONES),
    st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2030, 12, 31)),
    st.integers(1, 600),
)
def test_reach_keeps_the_order_of_wall_clock_times(name: str, naive: datetime, minutes: int) -> None:
    tz = zone(name)
    naive = naive.replace(second=0, microsecond=0)
    assert reach(naive, tz) <= reach(naive + timedelta(minutes=minutes), tz)
