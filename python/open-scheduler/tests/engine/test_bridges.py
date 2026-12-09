"""Bridge days (M8 spec §4.6): short stretches of working days that join days off with a holiday into a longer break.

Bavaria's public holidays, 2026: Thu Jan 1, Tue Jan 6, Fri Apr 3, Mon Apr 6, Fri May 1, Thu May 14, Mon May 25,
Thu Jun 4, Sat Oct 3, Sun Nov 1, Fri Dec 25, Sat Dec 26.
"""

from datetime import date
from decimal import Decimal

from open_scheduler.engine.bridges import Bridge, bridge_days
from open_scheduler.engine.calendars import Calendar, CalendarException, Hours, WeekPattern, localized
from open_scheduler.engine.holidays import HolidayRegion

DAY = (Hours(8 * 60, 16 * 60),)
OFF: tuple[Hours, ...] = ()
FULL_TIME = WeekPattern(None, (DAY, DAY, DAY, DAY, DAY, OFF, OFF))
MON_TO_WED = WeekPattern(None, (DAY, DAY, DAY, OFF, OFF, OFF, OFF))
BAVARIA = HolidayRegion("DE", "BY")


def calendar(
    week: WeekPattern = FULL_TIME, *, holidays: bool = True, exceptions: tuple[CalendarException, ...] = ()
) -> Calendar:
    return Calendar("c", "Europe/Berlin", (week,), (BAVARIA,) if holidays else (), (exceptions,))


def takes(found: list[Bridge]) -> list[tuple[date, ...]]:
    return [bridge.take for bridge in found]


def test_bavaria_2026_with_at_most_two_days() -> None:
    found = bridge_days(calendar(), date(2026, 1, 1), date(2026, 12, 31), 2)
    assert takes(found) == [
        (date(2026, 1, 2),),  # Thu Jan 1 → Fri
        (date(2026, 1, 5),),  # Mon before Tue Jan 6
        (date(2026, 5, 15),),  # Ascension Thursday → Friday
        (date(2026, 6, 5),),  # Corpus Christi Thursday → Friday
    ]


def test_the_ascension_friday_costs_one_day_for_four_off() -> None:
    found = bridge_days(calendar(), date(2026, 5, 1), date(2026, 5, 31), 2, holidays=localized("en"))
    friday = next(b for b in found if b.take[0].day == 15)
    assert (friday.off_from, friday.off_to, friday.off_days) == (date(2026, 5, 14), date(2026, 5, 17), 4)
    assert friday.holidays == ("Ascension Day",)


def test_an_ordinary_friday_isnt_one() -> None:
    assert bridge_days(calendar(holidays=False), date(2026, 1, 1), date(2026, 12, 31), 3) == []


def test_three_days_before_a_thursday_holiday() -> None:
    """Mon–Wed May 11–13 before Ascension: 3 days for Sat May 9 to Thu May 14, 6 off."""
    found = bridge_days(calendar(), date(2026, 5, 4), date(2026, 5, 20), 3)
    three = [b for b in found if len(b.take) == 3]
    assert [(b.take[0], b.off_days) for b in three] == [(date(2026, 5, 11), 6)]


def test_christmas_to_new_year_across_two_years() -> None:
    """Company days off on Dec 24 and Dec 31 2026: Mon–Wed Dec 28–30 join Dec 24 to Jan 3, 11 days for 3."""
    closed = (
        CalendarException(date(2026, 12, 24), date(2026, 12, 24), (), "Christmas Eve"),
        CalendarException(date(2026, 12, 31), date(2026, 12, 31), (), "New Year's Eve"),
    )
    found = bridge_days(calendar(exceptions=closed), date(2026, 7, 1), date(2027, 6, 30), 3, holidays=localized("en"))
    between = next(b for b in found if b.take[0] == date(2026, 12, 28))
    assert between.take == (date(2026, 12, 28), date(2026, 12, 29), date(2026, 12, 30))
    assert (between.off_from, between.off_to, between.off_days) == (date(2026, 12, 24), date(2027, 1, 3), 11)
    assert between.holidays == (
        "Christmas Eve",
        "Christmas Day",
        "Second Day of Christmas",
        "New Year's Eve",
        "New Year's Day",
    )


def test_a_holiday_on_the_windows_first_day() -> None:
    assert takes(bridge_days(calendar(), date(2026, 5, 14), date(2026, 5, 31), 2)) == [(date(2026, 5, 15),)]


def test_suggestions_lie_inside_the_window() -> None:
    """Fri Jan 2 joins a holiday inside the window, but isn't in a window starting Jan 3."""
    assert takes(bridge_days(calendar(), date(2026, 1, 3), date(2026, 1, 31), 2)) == [(date(2026, 1, 5),)]


def test_a_calendar_without_working_days_has_none() -> None:
    assert bridge_days(calendar(WeekPattern(None, (OFF,) * 7)), date(2026, 1, 1), date(2026, 12, 31), 3) == []


def test_an_exception_day_off_counts_like_a_holiday() -> None:
    closed = (CalendarException(date(2026, 3, 12), date(2026, 3, 12), (), "Company outing"),)
    found = bridge_days(calendar(holidays=False, exceptions=closed), date(2026, 3, 1), date(2026, 3, 31), 1)
    assert [(b.take, b.holidays) for b in found] == [((date(2026, 3, 13),), ("Company outing",))]


def test_a_part_day_exception_is_a_working_day() -> None:
    short = (Hours(8 * 60, 12 * 60),)
    morning = (CalendarException(date(2026, 3, 12), date(2026, 3, 12), short, "Short", Decimal("0.5")),)
    assert bridge_days(calendar(holidays=False, exceptions=morning), date(2026, 3, 1), date(2026, 3, 31), 2) == []


def test_a_holiday_on_a_part_timers_day_off_doesnt_count() -> None:
    """A Mon–Wed part-timer: Ascension (a Thursday) and May 1 (a Friday) are days off anyway."""
    assert bridge_days(calendar(MON_TO_WED), date(2026, 5, 4), date(2026, 5, 17), 3) == []


def test_a_saturday_holiday_doesnt_count() -> None:
    """German Unity Day falls on Saturday Oct 3 2026; for a Mon–Wed part-timer, Mon–Wed around it would join two
    long weekends, but no holiday falls on a day they'd work."""
    assert bridge_days(calendar(MON_TO_WED), date(2026, 9, 28), date(2026, 10, 11), 3) == []


def test_names_in_the_countrys_language_by_default() -> None:
    friday = bridge_days(calendar(), date(2026, 5, 14), date(2026, 5, 31), 1)[0]
    assert friday.holidays == ("Christi Himmelfahrt",)
