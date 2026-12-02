"""Calendars: inheritance, day plans, working and non-working time (spec §3.2, §3.3)."""

from datetime import date
from decimal import Decimal

from open_scheduler.engine.calendars import (
    MAX_CHAIN,
    CalendarException,
    DayPlan,
    HolidayRegion,
    Segment,
    day_plan,
    localized,
    non_working,
    resolve,
    working_time,
)
from open_scheduler.engine.intervals import Interval

from .calendar_helpers import DAYS, OFFICE, FakeHolidays, hours, level, utc, week

HOLIDAYS = FakeHolidays(
    {
        "XX": {date(2027, 1, 6): "Epiphany", date(2027, 1, 9): "Saturday Feast"},
        "YY": {date(2027, 1, 6): "Three Kings"},
        "ZZ": {date(2027, 1, 6): "Epiphany"},
    }
)
COMPANY = level("company", weeks=[OFFICE], holidays=[HolidayRegion("XX")])
PART_TIME_WEEK = week(mon="09:00-17:00", tue="09:00-17:00", wed="09:00-17:00")
PART_TIME = level("part", parent="company", zone=None, weeks=[PART_TIME_WEEK])
SHORT_DAYS = CalendarException(date(2027, 1, 13), date(2027, 1, 14), hours("09:00-12:00"), "Short days", Decimal("0.5"))
STOCKTAKING = CalendarException(date(2027, 1, 16), date(2027, 1, 16), hours("10:00-14:00"), "Stocktaking")
INVENTORY = CalendarException(date(2027, 1, 6), date(2027, 1, 6), hours("10:00-14:00"), "Inventory")


def daily(day_from: int, day_to: int, start_hour: int = 8, end_hour: int = 16, month: int = 1) -> list[Interval]:
    return [(utc(2027, month, d, start_hour), utc(2027, month, d, end_hour)) for d in range(day_from, day_to + 1)]


def test_office_hours_over_a_week() -> None:
    calendar = resolve([level("office", weeks=[OFFICE])])
    assert working_time(calendar, utc(2027, 1, 3, 23), utc(2027, 1, 10, 23), HOLIDAYS) == daily(4, 8)


def test_a_holiday_is_a_day_off() -> None:
    calendar = resolve([COMPANY])
    assert working_time(calendar, utc(2027, 1, 3, 23), utc(2027, 1, 10, 23), HOLIDAYS) == [
        *daily(4, 5),
        *daily(7, 8),
    ]


def test_a_part_time_calendar_keeps_its_parents_holidays() -> None:
    calendar = resolve([PART_TIME, COMPANY])
    assert calendar.time_zone == "Europe/Berlin"
    assert working_time(calendar, utc(2027, 1, 3, 23), utc(2027, 1, 10, 23), HOLIDAYS) == daily(4, 5)


def test_a_nearer_exception_wins_on_its_dates_only() -> None:
    eve = CalendarException(
        date(2027, 12, 24), date(2027, 12, 24), hours("09:00-12:00"), "Christmas Eve", Decimal("0.5")
    )
    new_year = CalendarException(
        date(2027, 12, 31), date(2027, 12, 31), hours("09:00-12:00"), "New Year's Eve", Decimal("0.5")
    )
    closed = CalendarException(date(2027, 12, 23), date(2027, 12, 24), (), "Closed")
    calendar = resolve(
        [
            level("lab", parent="company", zone=None, exceptions=[closed]),
            level("company", weeks=[OFFICE], exceptions=[eve, new_year]),
        ]
    )
    assert day_plan(calendar, date(2027, 12, 23), HOLIDAYS) == DayPlan("exception", (), "Closed", Decimal(1))
    assert day_plan(calendar, date(2027, 12, 24), HOLIDAYS) == DayPlan("exception", (), "Closed", Decimal(1))
    assert day_plan(calendar, date(2027, 12, 31), HOLIDAYS) == DayPlan(
        "exception", hours("09:00-12:00"), "New Year's Eve", Decimal("0.5")
    )
    assert day_plan(calendar, date(2027, 12, 22), HOLIDAYS) == DayPlan("week", hours("09:00-17:00"), "", Decimal(1))


def test_an_exception_from_above_a_calendars_own_week_can_only_shorten_or_close_its_days() -> None:
    company = level(
        "company", weeks=[OFFICE], holidays=[HolidayRegion("XX")], exceptions=[SHORT_DAYS, STOCKTAKING, INVENTORY]
    )
    part_time = resolve([PART_TIME, company])
    lab = resolve(
        [level("lab", parent="company", zone=None, weeks=[week(**dict.fromkeys(DAYS[:5], "08:00-18:00"))]), company]
    )
    short = DayPlan("exception", hours("09:00-12:00"), "Short days", Decimal("0.5"))
    assert day_plan(part_time, date(2027, 1, 13), HOLIDAYS) == short  # a Wednesday: shortened
    assert day_plan(lab, date(2027, 1, 13), HOLIDAYS) == short  # 08:00-18:00, shortened
    assert day_plan(part_time, date(2027, 1, 14), HOLIDAYS) == DayPlan("week", ())  # a Thursday: still off
    assert day_plan(part_time, date(2027, 1, 16), HOLIDAYS) == DayPlan("week", ())  # the company's Saturday
    assert day_plan(part_time, date(2027, 1, 6), HOLIDAYS) == DayPlan("holiday", (), "Epiphany")
    assert day_plan(resolve([company]), date(2027, 1, 6), HOLIDAYS).hours == hours("10:00-14:00")
    assert day_plan(resolve([company]), date(2027, 1, 16), HOLIDAYS).hours == hours("10:00-14:00")
    assert non_working(part_time, utc(2027, 1, 13, 23), utc(2027, 1, 14, 23), HOLIDAYS) == [
        Segment(utc(2027, 1, 13, 23), utc(2027, 1, 14, 23), "off")
    ]


def test_exceptions_from_the_level_the_week_comes_from_or_nearer_replace_the_day() -> None:
    team = resolve(
        [
            level("team", parent="dept", zone=None),
            level("dept", parent="company", zone=None, weeks=[PART_TIME_WEEK], exceptions=[STOCKTAKING]),
            level("company", weeks=[OFFICE], exceptions=[SHORT_DAYS]),
        ]
    )
    assert day_plan(team, date(2027, 1, 16), HOLIDAYS) == DayPlan("exception", hours("10:00-14:00"), "Stocktaking")
    assert day_plan(team, date(2027, 1, 13), HOLIDAYS).hours == hours("09:00-12:00")
    assert day_plan(team, date(2027, 1, 14), HOLIDAYS) == DayPlan("week", ())


def test_an_exception_comes_before_a_holiday() -> None:
    working_epiphany = CalendarException(date(2027, 1, 6), date(2027, 1, 6), hours("10:00-14:00"), "Inventory")
    calendar = resolve([level("c", weeks=[OFFICE], holidays=[HolidayRegion("XX")], exceptions=[working_epiphany])])
    assert day_plan(calendar, date(2027, 1, 6), HOLIDAYS).hours == hours("10:00-14:00")


def test_a_week_pattern_applies_from_its_date() -> None:
    shorter = week(date(2027, 1, 1), mon="09:00-13:00")
    calendar = resolve([level("c", weeks=[OFFICE, shorter])])
    assert day_plan(calendar, date(2026, 12, 28), HOLIDAYS).hours == hours("09:00-17:00")
    assert day_plan(calendar, date(2027, 1, 1), HOLIDAYS).hours == ()
    assert day_plan(calendar, date(2027, 1, 4), HOLIDAYS).hours == hours("09:00-13:00")
    assert day_plan(calendar, date(2027, 1, 5), HOLIDAYS).hours == ()


def test_24_00_ends_at_the_next_midnight_and_touching_hours_merge() -> None:
    calendar = resolve([level("night", weeks=[week(sat="22:00-24:00", sun="00:00-02:00")])])
    assert working_time(calendar, utc(2027, 1, 8, 23), utc(2027, 1, 10, 23), HOLIDAYS) == [
        (utc(2027, 1, 9, 21), utc(2027, 1, 10, 1))
    ]


def test_hours_inside_a_dst_gap_are_empty_and_hours_across_it_keep_what_exists() -> None:
    inside = resolve([level("c", weeks=[week(sun="02:30-02:45")])])
    across = resolve([level("c", weeks=[week(sun="02:30-03:15")])])
    window = (utc(2027, 3, 27, 23), utc(2027, 3, 28, 22))
    assert working_time(inside, *window, HOLIDAYS) == []
    assert working_time(across, *window, HOLIDAYS) == [(utc(2027, 3, 28, 1), utc(2027, 3, 28, 1, 15))]


def test_without_a_week_pattern_a_calendar_works_around_the_clock() -> None:
    calendar = resolve([level("always", holidays=[HolidayRegion("XX")])])
    assert working_time(calendar, utc(2027, 1, 4, 12), utc(2027, 1, 7, 12), HOLIDAYS) == [
        (utc(2027, 1, 4, 12), utc(2027, 1, 5, 23)),
        (utc(2027, 1, 6, 23), utc(2027, 1, 7, 12)),
    ]


def test_non_working_time_has_kinds_and_names_and_merges_neighbours() -> None:
    calendar = resolve([COMPANY])
    assert non_working(calendar, utc(2027, 1, 7, 23), utc(2027, 1, 10, 23), HOLIDAYS) == [
        Segment(utc(2027, 1, 7, 23), utc(2027, 1, 8, 8), "off", ""),
        Segment(utc(2027, 1, 8, 16), utc(2027, 1, 8, 23), "off", ""),
        Segment(utc(2027, 1, 8, 23), utc(2027, 1, 9, 23), "holiday", "Saturday Feast"),
        Segment(utc(2027, 1, 9, 23), utc(2027, 1, 10, 23), "off", ""),
    ]


def test_the_rest_of_an_exception_day_is_named_after_it() -> None:
    eve = CalendarException(date(2027, 12, 24), date(2027, 12, 24), hours("09:00-12:00"), "Christmas Eve")
    calendar = resolve([level("c", weeks=[OFFICE], exceptions=[eve])])
    assert non_working(calendar, utc(2027, 12, 23, 23), utc(2027, 12, 24, 23), HOLIDAYS) == [
        Segment(utc(2027, 12, 23, 23), utc(2027, 12, 24, 8), "exception", "Christmas Eve"),
        Segment(utc(2027, 12, 24, 11), utc(2027, 12, 24, 23), "exception", "Christmas Eve"),
    ]


def test_holidays_of_several_regions_on_one_date_join_their_names() -> None:
    both = resolve(
        [level("c", weeks=[OFFICE], holidays=[HolidayRegion("XX"), HolidayRegion("YY"), HolidayRegion("ZZ")])]
    )
    assert day_plan(both, date(2027, 1, 6), HOLIDAYS) == DayPlan("holiday", (), "Epiphany, Three Kings", Decimal(1))


def test_the_language_reaches_the_holiday_lookup() -> None:
    lookup = FakeHolidays({})
    non_working(resolve([COMPANY]), utc(2027, 1, 4), utc(2027, 1, 5), lookup, language="de")
    assert set(lookup.languages) == {"de"}


def test_inheritance_reads_at_most_five_calendars() -> None:
    chain = [level(f"c{i}", parent=f"c{i + 1}", zone=None, holidays=[HolidayRegion(f"C{i}")]) for i in range(7)]
    chain[2] = level("c2", parent="c3", zone="Asia/Tokyo", weeks=[OFFICE], holidays=[HolidayRegion("C2")])
    chain[6] = level("c6", zone="Europe/Berlin", weeks=[week(mon="00:00-01:00")])
    calendar = resolve(chain)
    assert MAX_CHAIN == 5
    assert [region.country for region in calendar.holidays] == ["C0", "C1", "C2", "C3", "C4"]
    assert calendar.time_zone == "Asia/Tokyo"
    assert calendar.weeks == (OFFICE,)


def test_a_chain_without_a_zone_falls_back_to_utc() -> None:
    assert resolve([level("c", zone=None)]).time_zone == "UTC"


BAVARIA = resolve([level("by", weeks=[OFFICE], zone="Europe/Berlin", holidays=[HolidayRegion("DE", "BY")])])


def names_on_christmas(locale: str | None) -> list[str]:
    segments = non_working(BAVARIA, utc(2026, 12, 24, 23), utc(2026, 12, 25, 23), localized(locale))
    return [segment.name for segment in segments]


def test_holiday_names_follow_the_locale_per_country() -> None:
    assert names_on_christmas("en") == ["Christmas Day"]  # Germany names its holidays in en_US
    assert names_on_christmas("en-GB") == ["Christmas Day"]
    assert names_on_christmas("de-AT") == ["Erster Weihnachtstag"]
    assert names_on_christmas("fr") == ["Erster Weihnachtstag"]  # no French: the country's own language
    assert names_on_christmas(None) == ["Erster Weihnachtstag"]
