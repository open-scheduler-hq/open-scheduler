"""The repeat rule and its occurrences (M2 spec §7.2)."""

import time
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.recurrence import (
    MAX_OCCURRENCES,
    Frequency,
    Occurrence,
    RecurrenceRule,
    RuleError,
    SeriesEmpty,
    SeriesTooLong,
    expand,
    expand_local,
    parse_rule,
)

BERLIN = zone("Europe/Berlin")
NEW_YORK = zone("America/New_York")
HOUR = timedelta(hours=1)


def local(year: int, month: int, day: int, hour: int = 0, minute: int = 0, tz: ZoneInfo = BERLIN) -> datetime:
    """A wall-clock time in `tz`, as UTC."""
    return to_utc(datetime(year, month, day, hour, minute), tz)


def walls(occurrences: list[Occurrence], tz: ZoneInfo = BERLIN) -> list[datetime]:
    """The occurrences' starts as naive wall-clock times in `tz`."""
    return [o.start.astimezone(tz).replace(tzinfo=None) for o in occurrences]


def series(text: str, start: datetime, length: timedelta = HOUR, tz: ZoneInfo = BERLIN) -> list[Occurrence]:
    return expand(parse_rule(text), start, start + length, tz)


# Parsing


def test_a_rule_with_every_allowed_part_parses() -> None:
    rule = parse_rule("FREQ=MONTHLY;INTERVAL=2;COUNT=6;BYDAY=MO,-1FR;BYMONTHDAY=1,-1;BYMONTH=7,1;BYSETPOS=1,-1;WKST=SU")
    assert rule == RecurrenceRule(
        freq=Frequency.MONTHLY,
        interval=2,
        count=6,
        by_day=((None, 0), (-1, 4)),
        by_month_day=(-1, 1),
        by_month=(1, 7),
        by_set_pos=(-1, 1),
        week_start=6,
    )
    assert (
        rule.text == "FREQ=MONTHLY;COUNT=6;INTERVAL=2;BYDAY=MO,-1FR;BYMONTHDAY=-1,1;BYMONTH=1,7;BYSETPOS=-1,1;WKST=SU"
    )
    assert parse_rule(rule.text) == rule


def test_names_and_values_are_read_in_any_case_and_written_in_upper_case() -> None:
    rule = parse_rule("freq=weekly;byday=We,mo;until=20270331;interval=1;wkst=MO")
    assert (rule.freq, rule.until, rule.by_day) == (
        Frequency.WEEKLY,
        datetime(2027, 3, 31).date(),
        ((None, 0), (None, 2)),
    )
    assert rule.text == "FREQ=WEEKLY;UNTIL=20270331;BYDAY=MO,WE"  # the defaults (INTERVAL=1, WKST=MO) are left out


@pytest.mark.parametrize(
    ("text", "reason", "part"),
    [
        ("", "syntax", "RRULE"),
        ("FREQ=DAILY;COUNT=2;", "syntax", ""),
        ("FREQ=DAILY;;COUNT=2", "syntax", ""),
        ("FREQ=DAILY;COUNT", "syntax", "COUNT"),
        ("FREQ=DAILY; COUNT=2", "syntax", "RRULE"),
        ("FREQ=DAILY;COUNT=2\r\nBYDAY=MO", "syntax", "RRULE"),
        ("FREQ=DAILY;COUNT=2\nX=1", "syntax", "RRULE"),
        ("FREQ=DAİLY;COUNT=2", "syntax", "RRULE"),
        ("RRULE:FREQ=DAILY;COUNT=2", "unknown_part", "RRULE:FREQ"),
        ("FREQ=DAILY;COUNT=2;BYHOUR=9", "unknown_part", "BYHOUR"),
        ("FREQ=YEARLY;COUNT=2;BYWEEKNO=20", "unknown_part", "BYWEEKNO"),
        ("FREQ=DAILY;COUNT=2;X-NAME=1", "unknown_part", "X-NAME"),
        ("FREQ=DAILY;COUNT=2;COUNT=3", "duplicate_part", "COUNT"),
        ("COUNT=2", "missing_part", "FREQ"),
        ("FREQ=DAILY", "missing_part", "COUNT"),
        ("FREQ=HOURLY;COUNT=2", "invalid_value", "FREQ"),
        ("FREQ=DAILY;COUNT=0", "invalid_value", "COUNT"),
        ("FREQ=DAILY;COUNT=-1", "invalid_value", "COUNT"),
        ("FREQ=DAILY;UNTIL=20270230", "invalid_value", "UNTIL"),
        ("FREQ=DAILY;UNTIL=20270101T000000Z", "invalid_value", "UNTIL"),
        ("FREQ=DAILY;COUNT=2;INTERVAL=0", "invalid_value", "INTERVAL"),
        ("FREQ=DAILY;COUNT=2;INTERVAL=1000", "invalid_value", "INTERVAL"),
        ("FREQ=WEEKLY;COUNT=2;BYDAY=XX", "invalid_value", "BYDAY"),
        ("FREQ=WEEKLY;COUNT=2;BYDAY=MO,", "invalid_value", "BYDAY"),
        ("FREQ=MONTHLY;COUNT=2;BYDAY=0MO", "invalid_value", "BYDAY"),
        ("FREQ=YEARLY;COUNT=2;BYDAY=54MO", "invalid_value", "BYDAY"),
        ("FREQ=MONTHLY;COUNT=2;BYMONTHDAY=0", "invalid_value", "BYMONTHDAY"),
        ("FREQ=MONTHLY;COUNT=2;BYMONTHDAY=32", "invalid_value", "BYMONTHDAY"),
        ("FREQ=YEARLY;COUNT=2;BYMONTH=13", "invalid_value", "BYMONTH"),
        ("FREQ=MONTHLY;COUNT=2;BYDAY=MO;BYSETPOS=0", "invalid_value", "BYSETPOS"),
        ("FREQ=WEEKLY;COUNT=2;WKST=XX", "invalid_value", "WKST"),
        ("FREQ=DAILY;COUNT=2;UNTIL=20270101", "not_allowed", "UNTIL"),
        ("FREQ=WEEKLY;COUNT=2;BYDAY=1MO", "not_allowed", "BYDAY"),
        ("FREQ=DAILY;COUNT=2;BYDAY=-1FR", "not_allowed", "BYDAY"),
        ("FREQ=WEEKLY;COUNT=2;BYMONTHDAY=1", "not_allowed", "BYMONTHDAY"),
        ("FREQ=MONTHLY;COUNT=2;BYSETPOS=1", "not_allowed", "BYSETPOS"),
    ],
)
def test_anything_outside_the_allowed_parts_is_refused_with_its_reason(text: str, reason: str, part: str) -> None:
    with pytest.raises(RuleError) as caught:
        parse_rule(text)
    assert (caught.value.reason, caught.value.part) == (reason, part)


def test_a_count_above_the_limit_parses_and_the_expansion_says_too_long() -> None:
    rule = parse_rule("FREQ=DAILY;COUNT=501")
    assert rule.count == 501
    with pytest.raises(SeriesTooLong):
        expand(rule, local(2027, 1, 4, 9), local(2027, 1, 4, 10), BERLIN)


# Expanding


def test_a_weekly_rule_on_two_days() -> None:
    found = series("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4", local(2027, 1, 4, 9))
    assert walls(found) == [datetime(2027, 1, d, 9) for d in (4, 6, 11, 13)]
    assert all(o.end - o.start == HOUR and o.recurrence_id == o.start for o in found)


def test_a_monthly_series_from_the_31st_skips_months_without_one() -> None:
    found = series("FREQ=MONTHLY;COUNT=4", local(2027, 1, 31, 9))
    assert walls(found) == [datetime(2027, m, 31, 9) for m in (1, 3, 5, 7)]


def test_the_last_day_of_the_month() -> None:
    found = series("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3", local(2027, 1, 31, 9))
    assert walls(found) == [datetime(2027, 1, 31, 9), datetime(2027, 2, 28, 9), datetime(2027, 3, 31, 9)]


def test_the_last_friday_and_the_last_working_day_of_the_month() -> None:
    fridays = series("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", local(2027, 1, 29, 9))
    assert walls(fridays) == [datetime(2027, 1, 29, 9), datetime(2027, 2, 26, 9), datetime(2027, 3, 26, 9)]
    weekdays = series("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", local(2027, 1, 29, 9))
    assert walls(weekdays) == [datetime(2027, 1, 29, 9), datetime(2027, 2, 26, 9), datetime(2027, 3, 31, 9)]


def test_until_is_a_local_date_in_the_series_zone() -> None:
    # 23:30 in New York is 04:30 UTC the next day: read in UTC, UNTIL would drop January 5.
    found = series("FREQ=DAILY;UNTIL=20270105", local(2027, 1, 1, 23, 30, NEW_YORK), tz=NEW_YORK)
    assert walls(found, NEW_YORK) == [datetime(2027, 1, d, 23, 30) for d in range(1, 6)]


def test_a_weekly_series_keeps_its_local_time_across_both_clock_changes() -> None:
    found = series("FREQ=WEEKLY;COUNT=34", local(2027, 3, 21, 9))  # Sundays, from before March 28 to after October 31
    assert {wall.time() for wall in walls(found)} == {datetime(2027, 1, 1, 9).time()}
    utc_hours = [o.start.hour for o in found]
    assert (utc_hours[0], utc_hours[1], utc_hours[-1]) == (8, 7, 8)


def test_a_start_inside_the_spring_gap_moves_forward_and_an_end_before_it_keeps_the_length() -> None:
    # 02:30–03:10 every day: on March 28, 02:30 doesn't exist and becomes 03:30, and 03:10 would come before it.
    found = series("FREQ=DAILY;COUNT=3", local(2027, 3, 27, 2, 30), timedelta(minutes=40))
    assert walls(found) == [datetime(2027, 3, 27, 2, 30), datetime(2027, 3, 28, 3, 30), datetime(2027, 3, 29, 2, 30)]
    assert [o.end - o.start for o in found] == [timedelta(minutes=40)] * 3


def test_an_end_inside_the_gap_moves_forward_with_it() -> None:
    found = series("FREQ=DAILY;COUNT=2", local(2027, 3, 27, 1, 30))  # 01:30–02:30
    assert [o.end - o.start for o in found] == [HOUR, HOUR]
    assert found[1].end.astimezone(BERLIN).replace(tzinfo=None) == datetime(2027, 3, 28, 3, 30)


def test_a_pattern_in_wall_clock_times_keeps_them_where_its_first_date_falls_in_the_gap() -> None:
    # A series that starts again from March 28 at 02:30 (M2 spec §7.4): only that day moves forward.
    rule = parse_rule("FREQ=DAILY;COUNT=3")
    found = expand_local(rule, datetime(2027, 3, 28, 2, 30), timedelta(minutes=40), timedelta(minutes=40), BERLIN)
    assert walls(found) == [datetime(2027, 3, 28, 3, 30), datetime(2027, 3, 29, 2, 30), datetime(2027, 3, 30, 2, 30)]
    assert [o.end - o.start for o in found] == [timedelta(minutes=40)] * 3
    assert found == expand(rule, local(2027, 3, 28, 3, 30), local(2027, 3, 28, 4, 10), BERLIN)[:1] + found[1:]


def test_a_start_off_the_rule_moves_to_the_first_occurrence() -> None:
    found = series("FREQ=WEEKLY;BYDAY=WE;COUNT=2", local(2027, 1, 4, 9))  # a Monday
    assert walls(found) == [datetime(2027, 1, 6, 9), datetime(2027, 1, 13, 9)]


def test_at_most_500_occurrences() -> None:
    assert len(series("FREQ=DAILY;COUNT=500", local(2027, 1, 4, 9))) == MAX_OCCURRENCES
    with pytest.raises(SeriesTooLong):
        series("FREQ=DAILY;UNTIL=20290101", local(2027, 1, 4, 9))  # 729 days


def test_the_last_occurrence_starts_within_three_years_of_the_first() -> None:
    assert len(series("FREQ=YEARLY;COUNT=4", local(2027, 1, 1, 9))) == 4  # January 1, 2030: exactly three years
    with pytest.raises(SeriesTooLong):
        series("FREQ=YEARLY;COUNT=5", local(2027, 1, 1, 9))
    with pytest.raises(SeriesTooLong):
        series("FREQ=MONTHLY;UNTIL=20300201", local(2027, 1, 1, 9))


@pytest.mark.parametrize(
    "text",
    [
        "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;COUNT=1",
        "FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30;UNTIL=99991231",
        "FREQ=WEEKLY;BYDAY=MO;BYSETPOS=2;COUNT=1",
        "FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=8;COUNT=1",
        "FREQ=DAILY;UNTIL=20261231",  # until before the start
    ],
)
def test_a_rule_without_occurrences_is_empty_quickly(text: str) -> None:
    started = time.perf_counter()
    with pytest.raises(SeriesEmpty):
        series(text, local(2027, 1, 1, 9))
    # dateutil.rrule scans every period up to the year 9999 for these: seconds for a daily rule.
    assert time.perf_counter() - started < 0.5


def test_a_sparse_rule_is_too_long_when_its_next_occurrence_comes_before_until() -> None:
    # Mondays that are February 29: 2044, 2072, 2112.
    started = time.perf_counter()
    with pytest.raises(SeriesTooLong):
        series("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO;UNTIL=99991231", local(2043, 6, 1, 9))
    assert time.perf_counter() - started < 0.5
    found = series("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO;UNTIL=20711231", local(2043, 6, 1, 9))
    assert walls(found) == [datetime(2044, 2, 29, 9)]


def test_occurrences_end_with_the_year_9998() -> None:
    assert len(series("FREQ=DAILY;UNTIL=99991231", local(9998, 12, 29, 9))) == 3
    with pytest.raises(SeriesTooLong):
        series("FREQ=DAILY;COUNT=4", local(9998, 12, 29, 9))


def test_byday_is_a_union_of_plain_and_numbered_days() -> None:
    # RFC 5545: every Monday and the last Friday. dateutil intersects the two and finds nothing.
    found = series("FREQ=MONTHLY;BYDAY=MO,-1FR;COUNT=6", local(2027, 1, 4, 9))
    assert walls(found) == [datetime(2027, 1, d, 9) for d in (4, 11, 18, 25, 29)] + [datetime(2027, 2, 1, 9)]


def test_numbered_days_count_within_the_months_of_a_yearly_rule_with_bymonth() -> None:
    found = series("FREQ=YEARLY;BYMONTH=3,11;BYDAY=-1SU;COUNT=3", local(2027, 1, 1, 9))
    assert walls(found) == [datetime(2027, 3, 28, 9), datetime(2027, 11, 28, 9), datetime(2028, 3, 26, 9)]
    found = series("FREQ=YEARLY;BYDAY=20MO;COUNT=2", local(2027, 1, 1, 9))  # the year's 20th Monday
    assert walls(found) == [datetime(2027, 5, 17, 9), datetime(2028, 5, 15, 9)]


def test_bysetpos_counts_over_the_whole_week_from_wkst() -> None:
    # The first of Monday and Friday is Monday. A start on a Wednesday waits for the next Monday; dateutil would cut
    # the first week at the start and take that Friday.
    found = series("FREQ=WEEKLY;BYDAY=MO,FR;BYSETPOS=1;COUNT=2", local(2027, 1, 6, 9))
    assert walls(found) == [datetime(2027, 1, 11, 9), datetime(2027, 1, 18, 9)]
    # With weeks from Sunday, Sunday comes first.
    found = series("FREQ=WEEKLY;BYDAY=MO,SU;BYSETPOS=1;WKST=SU;COUNT=2", local(2027, 1, 3, 9))
    assert walls(found) == [datetime(2027, 1, 3, 9), datetime(2027, 1, 10, 9)]


def test_every_other_week_counts_weeks_from_the_start() -> None:
    found = series("FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=4", local(2027, 1, 7, 9))  # a Thursday
    assert walls(found) == [datetime(2027, 1, d, 9) for d in (7, 19, 21)] + [datetime(2027, 2, 2, 9)]


def test_a_start_in_the_repeated_hour_means_its_first_instance() -> None:
    # 02:30 on October 31, 2027 happens twice in Berlin; §2.3 reads the wall-clock time as the first one (CEST), and
    # the end, 03:30 CET, keeps its wall-clock time too.
    second = datetime(2027, 10, 31, 1, 30, tzinfo=UTC)  # 02:30 CET
    found = expand(parse_rule("FREQ=DAILY;COUNT=2"), second, second + HOUR, BERLIN)
    assert (found[0].start, found[0].end) == (datetime(2027, 10, 31, 0, 30, tzinfo=UTC), second + HOUR)
    assert found[1].end - found[1].start == HOUR
