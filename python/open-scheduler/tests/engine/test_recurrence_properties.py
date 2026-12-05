"""Properties of the repeat rule and its expansion (M2 spec §7.2, §12)."""

from datetime import date, datetime, time, timedelta
from typing import Literal

from dateutil import rrule
from hypothesis import assume, given, settings
from hypothesis import strategies as st

from open_scheduler.engine.localtime import local_date, to_utc, zone
from open_scheduler.engine.recurrence import (
    Frequency,
    RecurrenceRule,
    RuleError,
    SeriesEmpty,
    SeriesTooLong,
    _starts,
    expand,
    parse_rule,
)

ZONES = ["Europe/Berlin", "America/New_York", "Australia/Lord_Howe", "America/Santiago"]
CODES = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
ALLOWED = {"FREQ", "UNTIL", "COUNT", "INTERVAL", "BYDAY", "BYMONTHDAY", "BYMONTH", "BYSETPOS", "WKST"}
weekdays = st.integers(min_value=0, max_value=6)


@st.composite
def rules(draw: st.DrawFn, *, mixed: bool = True) -> RecurrenceRule:
    """Random rules from the allowed parts; without `mixed`, BYDAY is all plain days or all numbered ones."""
    freq = draw(st.sampled_from(list(Frequency)))
    numbered = st.one_of(st.integers(1, 5), st.integers(-5, -1))
    ordinal: st.SearchStrategy[int | None] = st.none()
    if freq in (Frequency.MONTHLY, Frequency.YEARLY):
        ordinal = st.one_of(st.none(), numbered) if mixed else numbered if draw(st.booleans()) else st.none()
    by_day = draw(st.lists(st.tuples(ordinal, weekdays), max_size=3, unique=True))
    by_month_day = () if freq is Frequency.WEEKLY else draw(st.lists(st.integers(-31, 31).filter(bool), max_size=2))
    by_month = draw(st.lists(st.integers(1, 12), max_size=2)) if freq is not Frequency.DAILY else ()
    has_by = bool(by_day or by_month_day or by_month)
    by_set_pos = draw(st.lists(st.integers(-3, 3).filter(bool), max_size=2)) if has_by else []
    count = draw(st.one_of(st.none(), st.integers(1, 40)))
    until = None if count is not None else draw(st.dates(date(2026, 6, 1), date(2028, 12, 31)))
    text = ";".join(
        part
        for part in (
            f"FREQ={freq.value}",
            f"COUNT={count}" if count is not None else f"UNTIL={until:%Y%m%d}",
            f"INTERVAL={draw(st.integers(1, 4))}",
            "BYDAY=" + ",".join(f"{'' if n is None else n}{CODES[d]}" for n, d in by_day) if by_day else "",
            "BYMONTHDAY=" + ",".join(map(str, by_month_day)) if by_month_day else "",
            "BYMONTH=" + ",".join(map(str, by_month)) if by_month else "",
            "BYSETPOS=" + ",".join(map(str, by_set_pos)) if by_set_pos else "",
            f"WKST={draw(st.sampled_from(CODES))}",
        )
        if part
    )
    return parse_rule(text)


templates = st.tuples(
    st.datetimes(datetime(2026, 1, 1), datetime(2028, 12, 31)).map(lambda t: t.replace(second=0, microsecond=0)),
    st.integers(15, 2 * 24 * 60).map(lambda minutes: timedelta(minutes=minutes)),
    st.sampled_from(ZONES),
)


@settings(max_examples=300, deadline=None)
@given(rules(), templates)
def test_occurrences_are_sorted_distinct_within_the_rule_and_keep_their_local_time(
    rule: RecurrenceRule, template: tuple[datetime, timedelta, str]
) -> None:
    wall, length, name = template
    tz = zone(name)
    start = to_utc(wall, tz)
    try:
        found = expand(rule, start, start + length, tz)
    except (SeriesEmpty, SeriesTooLong):
        return
    starts = [o.start for o in found]
    assert starts == sorted(set(starts))
    assert all(o.recurrence_id == o.start < o.end for o in found)
    if rule.count is not None:
        assert len(found) <= rule.count
    if rule.until is not None:
        assert all(local_date(o.start, tz) <= rule.until for o in found)
    # The template's own wall-clock time: a `wall` inside a gap starts at the first moment after it (02:00 on New
    # York's spring-forward day is 03:00), and that is the time the series keeps.
    kept = start.astimezone(tz).time()
    for o in found:
        # That time on the occurrence's date, or the first moment after it inside a gap.
        assert o.start == to_utc(datetime.combine(local_date(o.start, tz), kept), tz) or o.start == to_utc(
            datetime.combine(local_date(o.start, tz) - timedelta(days=1), kept), tz
        )


_DATEUTIL: dict[Frequency, Literal[0, 1, 2, 3]] = {
    Frequency.DAILY: rrule.DAILY,
    Frequency.WEEKLY: rrule.WEEKLY,
    Frequency.MONTHLY: rrule.MONTHLY,
    Frequency.YEARLY: rrule.YEARLY,
}
# The Gregorian calendar repeats every 400 years. For a rule that never matches, dateutil scans every period up to the
# year 9999, so the comparison runs 7,600 years (19 cycles) later, on the same calendar, where that scan is short.
_LATER = 7600


@settings(max_examples=400, deadline=None)
@given(
    rules(mixed=False),
    st.datetimes(datetime(2026, 1, 1), datetime(2028, 12, 31)).map(lambda t: t.replace(second=0, microsecond=0)),
)
def test_the_walk_matches_dateutil_where_dateutil_follows_rfc_5545(rule: RecurrenceRule, start: datetime) -> None:
    start = start.replace(year=start.year + _LATER)
    stop = start + timedelta(days=500)
    ours = list(_starts(rule, start, stop))
    # RFC 5545's defaults from the start, given to dateutil explicitly, so a weekly rule can start on its week's first
    # day: dateutil cuts the first week at DTSTART, which moves BYSETPOS.
    by_day, by_month, by_month_day = rule.by_day, rule.by_month, rule.by_month_day
    if not by_day and not by_month_day:
        if rule.freq is Frequency.YEARLY:
            by_month, by_month_day = by_month or (start.month,), (start.day,)
        elif rule.freq is Frequency.MONTHLY:
            by_month_day = (start.day,)
        elif rule.freq is Frequency.WEEKLY:
            by_day = ((None, start.weekday()),)
    weekly = rule.freq is Frequency.WEEKLY
    theirs = rrule.rrule(
        _DATEUTIL[rule.freq],
        dtstart=start - timedelta(days=(start.weekday() - rule.week_start) % 7) if weekly else start,
        interval=rule.interval,
        wkst=rule.week_start,
        until=stop,
        byweekday=[rrule.weekday(d, n) for n, d in by_day] or None,
        bymonthday=list(by_month_day) or None,
        bymonth=list(by_month) or None,
        bysetpos=list(rule.by_set_pos) or None,
        cache=False,
    )
    assert ours == [t for t in theirs if t >= start]


def _naive_daily(first: date, interval: int, count: int) -> list[date]:
    return [first + timedelta(days=interval * i) for i in range(count)]


def _naive_weekly(first: date, days: set[int], interval: int, count: int) -> list[date]:
    """Day by day from `first`: the days whose weekday is in `days`, in weeks (from Monday) `interval` apart."""
    monday = first - timedelta(days=first.weekday())
    found: list[date] = []
    day = first
    while len(found) < count:
        if day.weekday() in days and ((day - monday).days // 7) % interval == 0:
            found.append(day)
        day += timedelta(days=1)
    return found


@settings(max_examples=200, deadline=None)
@given(
    st.dates(date(2026, 1, 1), date(2028, 12, 31)),
    st.integers(0, 23 * 60 + 45).map(lambda minutes: time(minutes // 60, minutes % 60)),
    st.sampled_from(ZONES),
    st.integers(1, 5),
    st.integers(1, 30),
    st.one_of(st.none(), st.sets(weekdays, min_size=1, max_size=7)),
)
def test_simple_rules_equal_a_naive_day_by_day_expansion(
    first: date, at: time, name: str, interval: int, count: int, days: set[int] | None
) -> None:
    tz = zone(name)
    if days is None:
        text, expected = f"FREQ=DAILY;INTERVAL={interval};COUNT={count}", _naive_daily(first, interval, count)
    else:
        codes = ",".join(CODES[d] for d in sorted(days))
        text = f"FREQ=WEEKLY;INTERVAL={interval};COUNT={count};BYDAY={codes}"
        expected = _naive_weekly(first, days, interval, count)
    assume(expected[-1] <= first.replace(year=first.year + 3) if (first.month, first.day) != (2, 29) else True)
    start = to_utc(datetime.combine(first, at), tz)
    try:
        found = expand(parse_rule(text), start, start + timedelta(hours=1), tz)
    except SeriesTooLong:
        assume(False)
        return
    # The dates the rule produced: a time a gap moved forward stays on its date in these zones.
    assert [local_date(o.start, tz) for o in found] == expected


@given(st.from_regex(r"[A-Z][A-Z-]{0,11}", fullmatch=True).filter(lambda name: name not in ALLOWED))
def test_a_part_outside_the_allowed_ones_is_refused(name: str) -> None:
    try:
        parse_rule(f"FREQ=DAILY;COUNT=2;{name}=1")
    except RuleError as error:
        assert (error.reason, error.part) == ("unknown_part", name)
    else:
        raise AssertionError(f"{name} was accepted")


@given(st.text(max_size=80))
def test_any_text_is_refused_or_reads_back_the_same(text: str) -> None:
    try:
        rule = parse_rule(text)
    except RuleError:
        return
    assert parse_rule(rule.text) == rule


@given(rules())
def test_a_rule_reads_back_from_its_text(rule: RecurrenceRule) -> None:
    assert parse_rule(rule.text) == rule
