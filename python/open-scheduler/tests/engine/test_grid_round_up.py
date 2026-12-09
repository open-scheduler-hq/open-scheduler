"""Rounding a return up to the booking type's grid (M8 spec §5.1 "Returning early"; part D plan decisions 8, 35)."""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.rules import Granularity, grid_step_after, on_grid, round_up_to_grid

BERLIN = ZoneInfo("Europe/Berlin")
AUCKLAND = ZoneInfo("Pacific/Auckland")


def utc(*args: int) -> datetime:
    return datetime(*args, tzinfo=UTC)


@pytest.mark.parametrize(
    ("t", "granularity", "step", "tz", "expected"),
    [
        # `any` leaves every time as it is.
        (utc(2027, 3, 2, 9, 7, 13), Granularity.ANY, 15, BERLIN, utc(2027, 3, 2, 9, 7, 13)),
        # minutes: on the grid stays; a second after moves to the next line; a second before reaches it.
        (utc(2027, 3, 2, 9, 0), Granularity.MINUTE, 15, BERLIN, utc(2027, 3, 2, 9, 0)),
        (utc(2027, 3, 2, 9, 0, 1), Granularity.MINUTE, 15, BERLIN, utc(2027, 3, 2, 9, 15)),
        (utc(2027, 3, 2, 9, 14, 59), Granularity.MINUTE, 15, BERLIN, utc(2027, 3, 2, 9, 15)),
        (utc(2027, 3, 2, 9, 31), Granularity.MINUTE, 30, BERLIN, utc(2027, 3, 2, 10, 0)),
        # Berlin in winter is UTC+1: local 10:00:01 → 11:00 local is 10:00 UTC with a 60-minute step.
        (utc(2027, 3, 2, 9, 0, 1), Granularity.MINUTE, 60, BERLIN, utc(2027, 3, 2, 10, 0)),
        # half days: local 00:00 and 12:00.
        (utc(2027, 3, 2, 10, 0), Granularity.HALF_DAY, 15, BERLIN, utc(2027, 3, 2, 11, 0)),
        (utc(2027, 3, 2, 11, 0), Granularity.HALF_DAY, 15, BERLIN, utc(2027, 3, 2, 11, 0)),
        (utc(2027, 3, 2, 11, 0, 1), Granularity.HALF_DAY, 15, BERLIN, utc(2027, 3, 2, 23, 0)),
        # days: the next local midnight.
        (utc(2027, 3, 2, 9, 0), Granularity.DAY, 15, BERLIN, utc(2027, 3, 2, 23, 0)),
        (utc(2027, 3, 2, 23, 0), Granularity.DAY, 15, BERLIN, utc(2027, 3, 2, 23, 0)),
        # Berlin's October night (clocks go back at 03:00 CEST on 2027-10-31): local midnight of Nov 1 is 23:00 UTC.
        (utc(2027, 10, 31, 1, 30), Granularity.DAY, 15, BERLIN, utc(2027, 10, 31, 23, 0)),
        # Berlin's March night (clocks jump at 02:00 CET on 2027-03-28): the next midnight is 22:00 UTC (CEST).
        (utc(2027, 3, 28, 0, 30), Granularity.DAY, 15, BERLIN, utc(2027, 3, 28, 22, 0)),
        # Minute grids on DST nights (final review I6). October: 01:10 UTC is 02:10 CET, the repeated hour's second
        # pass; 02:15 CET is 01:15 UTC. 00:50 UTC is 02:50 CEST; the next wall-clock line is 02:00 CET, 01:00 UTC.
        (utc(2027, 10, 31, 1, 10), Granularity.MINUTE, 15, BERLIN, utc(2027, 10, 31, 1, 15)),
        (utc(2027, 10, 31, 0, 50), Granularity.MINUTE, 15, BERLIN, utc(2027, 10, 31, 1, 0)),
        # March: 00:40 UTC is 01:40 CET; the next line, 02:15, is skipped, so the jump to 03:00 CEST (01:00 UTC).
        (utc(2027, 3, 28, 0, 40), Granularity.MINUTE, 45, BERLIN, utc(2027, 3, 28, 1, 0)),
        # Auckland (UTC+13 in its summer): 2027-01-10 09:00 local is 2027-01-09 20:00 UTC.
        (utc(2027, 1, 9, 20, 0), Granularity.DAY, 15, AUCKLAND, utc(2027, 1, 10, 11, 0)),
        (utc(2027, 1, 9, 20, 0), Granularity.HALF_DAY, 15, AUCKLAND, utc(2027, 1, 9, 23, 0)),
    ],
)
def test_rounds_up_to_the_grid(
    t: datetime, granularity: Granularity, step: int, tz: ZoneInfo, expected: datetime
) -> None:
    assert round_up_to_grid(t, granularity, step, tz) == expected


@pytest.mark.parametrize(
    ("t", "granularity", "step", "tz", "expected"),
    [
        (utc(2027, 3, 2, 9, 0), Granularity.ANY, 15, BERLIN, utc(2027, 3, 2, 9, 1)),
        (utc(2027, 3, 2, 9, 0), Granularity.MINUTE, 15, BERLIN, utc(2027, 3, 2, 9, 15)),
        (utc(2027, 3, 2, 9, 7), Granularity.MINUTE, 15, BERLIN, utc(2027, 3, 2, 9, 15)),
        (utc(2027, 3, 2, 11, 0), Granularity.HALF_DAY, 15, BERLIN, utc(2027, 3, 2, 23, 0)),
        (utc(2027, 3, 1, 23, 0), Granularity.DAY, 15, BERLIN, utc(2027, 3, 2, 23, 0)),
        # A 25-hour day is one step.
        (utc(2027, 10, 30, 22, 0), Granularity.DAY, 15, BERLIN, utc(2027, 10, 31, 23, 0)),
    ],
)
def test_one_step_after(t: datetime, granularity: Granularity, step: int, tz: ZoneInfo, expected: datetime) -> None:
    """The release's floor (decision 8): the first grid line strictly after `t`; for `any`, one minute later."""
    assert grid_step_after(t, granularity, step, tz) == expected


ZONES = st.sampled_from([BERLIN, AUCKLAND, ZoneInfo("America/Los_Angeles"), ZoneInfo("UTC")])
GRIDS = st.sampled_from(
    [(Granularity.MINUTE, 15), (Granularity.MINUTE, 30), (Granularity.HALF_DAY, 15), (Granularity.DAY, 15)]
)
TIMES = st.datetimes(min_value=datetime(2026, 1, 1), max_value=datetime(2029, 12, 31)).map(
    lambda naive: naive.replace(tzinfo=UTC)
)


@settings(max_examples=400, deadline=None)
@given(TIMES, GRIDS, ZONES)
def test_the_result_is_the_first_grid_line_at_or_after(
    t: datetime, grid: tuple[Granularity, int], tz: ZoneInfo
) -> None:
    granularity, step = grid
    rounded = round_up_to_grid(t, granularity, step, tz)
    assert rounded >= t
    assert on_grid(rounded, granularity, step, tz)
    # A `day` step is a calendar day in wall-clock terms, so the gap is at most a 25-hour day.
    assert rounded - t <= timedelta(hours=25)
    if granularity is Granularity.MINUTE:  # every whole minute in [t, rounded) is off the grid
        minute = (t + timedelta(seconds=59, microseconds=999999)).replace(second=0, microsecond=0)
        while minute < rounded:
            assert not on_grid(minute, granularity, step, tz)
            minute += timedelta(minutes=1)


@pytest.mark.parametrize("step", [15, 45, 60])
@pytest.mark.parametrize(
    ("tz", "night"),
    [
        (BERLIN, utc(2027, 10, 30, 23, 0)),
        (BERLIN, utc(2027, 3, 27, 23, 0)),
        (AUCKLAND, utc(2027, 4, 3, 11, 0)),
        (AUCKLAND, utc(2027, 9, 25, 11, 0)),
    ],
)
def test_dst_nights_on_minute_grids_minute_by_minute(tz: ZoneInfo, night: datetime, step: int) -> None:
    """Every minute of a transition night rounds to the first moment at or after it that is on the grid (final
    review I6: the repeated hour's second pass and a gap's jump are lines too)."""
    t = night
    while t < night + timedelta(hours=6):
        rounded = round_up_to_grid(t, Granularity.MINUTE, step, tz)
        first = t
        while not on_grid(first, Granularity.MINUTE, step, tz):
            first += timedelta(minutes=1)
        assert rounded == first, t
        t += timedelta(minutes=1)
