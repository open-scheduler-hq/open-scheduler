"""Builders for calendar tests: hours as "09:00-17:00", weeks by day name, and a fake holiday lookup."""

from collections.abc import Iterable, Mapping
from datetime import UTC, date, datetime

from open_scheduler.engine.calendars import CalendarException, CalendarLevel, HolidayRegion, Hours, WeekPattern

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


def minutes(hhmm: str) -> int:
    hours, mins = hhmm.split(":")
    return int(hours) * 60 + int(mins)


def hours(text: str) -> tuple[Hours, ...]:
    """ "09:00-12:00,13:00-17:00" → two Hours; "" → closed."""
    if not text:
        return ()
    return tuple(Hours(minutes(part.split("-")[0]), minutes(part.split("-")[1])) for part in text.split(","))


def week(valid_from: date | None = None, **days: str) -> WeekPattern:
    """`days` by name: week(mon="09:00-17:00", tue="09:00-12:00,13:00-17:00")."""
    assert set(days) <= set(DAYS)
    return WeekPattern(valid_from, tuple(hours(days.get(name, "")) for name in DAYS))


OFFICE = week(**dict.fromkeys(DAYS[:5], "09:00-17:00"))


def level(
    id: str,
    parent: str | None = None,
    zone: str | None = "Europe/Berlin",
    weeks: Iterable[WeekPattern] = (),
    holidays: Iterable[HolidayRegion] = (),
    exceptions: Iterable[CalendarException] = (),
) -> CalendarLevel:
    return CalendarLevel(id, parent, zone, tuple(weeks), tuple(holidays), tuple(exceptions))


class FakeHolidays:
    """A holiday lookup over fixed dates: {country: {date: name}}. Records the languages it was asked for."""

    def __init__(self, table: Mapping[str, Mapping[date, str]]) -> None:
        self.table = table
        self.languages: list[str | None] = []

    def __call__(self, region: HolidayRegion, year: int, language: str | None) -> Mapping[date, str]:
        self.languages.append(language)
        return {day: name for day, name in self.table.get(region.country, {}).items() if day.year == year}


def utc(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC)
