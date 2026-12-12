"""Property tests for granularity, added time and the working-time rule (spec §4.1, §4.3, §12)."""

from datetime import UTC, datetime, time, timedelta

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from open_scheduler.engine.calendars import day_plan
from open_scheduler.engine.localtime import local_date, to_utc, zone
from open_scheduler.engine.rules import Granularity, Scope, WorkingTimeRule, added_time, on_grid
from open_scheduler.engine.rules import OnViolation as V

from .rule_helpers import LAB, NO_HOLIDAYS, OFFICE_CALENDAR, SICK, check, local, rules, spec
from .test_calendars_properties import CHANGE_DAYS, ZONES

STEPS = (5, 15, 30, 45, 60, 90, 120, 360, 720, 1440)
MINUTE = timedelta(minutes=1)
WINDOW = timedelta(hours=4)


def changes(name: str) -> list[datetime]:
    """Every moment in 2026–2028 at which the zone's offset changes."""
    tz = zone(name)
    found: list[datetime] = []
    for day in CHANGE_DAYS[name]:
        moment = to_utc(datetime.combine(day, time()), tz)
        for _ in range(3 * 24 * 60):
            if (
                moment.astimezone(tz).utcoffset() != (moment - MINUTE).astimezone(tz).utcoffset()
                and moment not in found
            ):
                found.append(moment)
            moment += MINUTE
    return found


@pytest.mark.parametrize("name", [name for name in ZONES if name != "UTC"])
def test_on_grid_near_every_dst_change(name: str) -> None:
    """Every minute within 4 hours of every change: on the grid exactly when its wall clock is a grid time, or when
    `to_utc` puts a grid time of a nearby date there (a time a gap skipped, moved forward)."""
    tz = zone(name)
    assert len(changes(name)) == 6
    for change in changes(name):
        days = [local_date(change, tz) + timedelta(days=offset) for offset in (-1, 0, 1)]
        for step in STEPS:
            granularity = {720: Granularity.HALF_DAY, 1440: Granularity.DAY}.get(step, Granularity.MINUTE)
            images = {
                to_utc(datetime.combine(day, time()) + timedelta(minutes=minute), tz)
                for day in days
                for minute in range(0, 1440, step)
            }
            moment = change - WINDOW
            while moment < change + WINDOW:
                wall = moment.astimezone(tz)
                expected = (wall.hour * 60 + wall.minute) % step == 0 or moment in images
                assert on_grid(moment, granularity, step, tz) == expected, (moment, wall, step)
                moment += MINUTE


def minutes(start: datetime, end: datetime) -> set[int]:
    base = datetime(2027, 1, 4, tzinfo=UTC)
    return set(range(int((start - base).total_seconds()) // 60, int((end - base).total_seconds()) // 60))


ranges = st.tuples(st.integers(0, 120), st.integers(1, 120)).map(
    lambda pair: (
        datetime(2027, 1, 4, tzinfo=UTC) + MINUTE * pair[0],
        datetime(2027, 1, 4, tzinfo=UTC) + MINUTE * (pair[0] + pair[1]),
    )
)
resource_sets = st.lists(st.sampled_from(["r1", "r2", "r3"]), min_size=1, max_size=3, unique=True)


@given(ranges, resource_sets, st.one_of(st.none(), st.tuples(ranges, resource_sets, st.sampled_from([LAB, SICK]))))
def test_added_time_is_the_new_range_minus_the_stored_one(
    new: tuple[datetime, datetime],
    resources: list[str],
    before: tuple[tuple[datetime, datetime], list[str], str] | None,
) -> None:
    candidate = spec("b", *new, *resources)
    stored = None if before is None else spec("b", *before[0], *before[1], type_id=before[2])
    added = added_time(candidate, stored)
    assert set(added) == set(resources)
    for resource in resources:
        expected = minutes(*new)
        if stored is not None and stored.booking_type_id == LAB and resource in before[1]:  # type: ignore[index]
            expected -= minutes(stored.start, stored.end)
        assert set().union(*(minutes(s, e) for s, e in added[resource])) == expected


QUARTER = timedelta(minutes=15)
quarters = st.integers(0, 4 * 24 * 7)


@settings(max_examples=200, deadline=None)
@given(quarters, st.integers(1, 4 * 30), st.one_of(st.none(), st.tuples(quarters, st.integers(1, 4 * 30))))
def test_the_whole_booking_rule_fires_exactly_when_an_added_minute_is_outside_working_time(
    start: int, length: int, before: tuple[int, int] | None
) -> None:
    week = local(2027, 1, 4)  # a week of office hours in Berlin, without DST changes
    candidate = spec("b", week + QUARTER * start, week + QUARTER * (start + length), "r1")
    stored = None if before is None else spec("b", week + QUARTER * before[0], week + QUARTER * sum(before), "r1")
    found = check(candidate, stored, rules(WorkingTimeRule(Scope.ENTIRE, V.REJECT)))
    added = added_time(candidate, stored)["r1"]
    tz = zone(OFFICE_CALENDAR.time_zone)
    outside = False
    for added_start, added_end in added:
        moment = added_start
        while moment < added_end:
            wall = moment.astimezone(tz)
            hours = day_plan(OFFICE_CALENDAR, wall.date(), NO_HOLIDAYS).hours
            if not any(h.start <= wall.hour * 60 + wall.minute < h.end for h in hours):
                outside = True
            moment += QUARTER
    assert bool(found) == outside


@settings(max_examples=200, deadline=None)
@given(quarters, st.integers(1, 4 * 80), st.one_of(st.none(), st.tuples(quarters, st.integers(1, 4 * 80))))
def test_the_some_rule_fires_exactly_when_a_change_leaves_no_working_minute(
    start: int, length: int, before: tuple[int, int] | None
) -> None:
    """No working quarter hour in the booking, and the change is why: it's new, it adds time, or it had one before."""
    week = local(2027, 1, 4)
    tz = zone(OFFICE_CALENDAR.time_zone)

    def works(first: datetime, end: datetime) -> bool:
        moment = first
        while moment < end:
            wall = moment.astimezone(tz)
            hours = day_plan(OFFICE_CALENDAR, wall.date(), NO_HOLIDAYS).hours
            if any(h.start <= wall.hour * 60 + wall.minute < h.end for h in hours):
                return True
            moment += QUARTER
        return False

    candidate = spec("b", week + QUARTER * start, week + QUARTER * (start + length), "r1")
    stored = None if before is None else spec("b", week + QUARTER * before[0], week + QUARTER * sum(before), "r1")
    found = check(candidate, stored, rules(WorkingTimeRule(Scope.SOME, V.REJECT)))
    why = (
        stored is None
        or candidate.start < stored.start
        or candidate.end > stored.end
        or works(stored.start, stored.end)
    )
    assert bool(found) == (why and not works(candidate.start, candidate.end))
