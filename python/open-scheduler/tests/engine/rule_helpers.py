"""Builders for booking-rule tests: bookings in Berlin local time, rule lists and a check with defaults."""

from collections.abc import Callable, Mapping, Sequence
from datetime import datetime

from open_scheduler.engine import Allocation, Blocks, BookingSpec, OnConflict
from open_scheduler.engine.calendars import Calendar, resolve
from open_scheduler.engine.durations import Duration, parse_duration
from open_scheduler.engine.localtime import to_utc, zone
from open_scheduler.engine.rules import Granularity, PluginRule, Rule, TypeRules, Violation, check_type_rules

from .calendar_helpers import OFFICE, FakeHolidays, level

BERLIN = zone("Europe/Berlin")
LAB, VACATION, SICK = "lab", "vacation", "sick"
NO_HOLIDAYS = FakeHolidays({})
OFFICE_CALENDAR: Calendar = resolve([level("office", weeks=[OFFICE])])


def local(year: int, month: int, day: int, hour: int = 0, minute: int = 0, second: int = 0) -> datetime:
    """A Berlin wall-clock time, as UTC."""
    return to_utc(datetime(year, month, day, hour, minute, second), BERLIN)


def spec(id: str, start: datetime, end: datetime, *resources: str, type_id: str = LAB) -> BookingSpec:
    return BookingSpec(
        id=id,
        workspace_id="w1",
        blocks=Blocks.SHARED,
        on_conflict=OnConflict.REJECT,
        start=start,
        end=end,
        allocations=tuple(Allocation(resource) for resource in resources),
        booking_type_id=type_id,
    )


def d(text: str) -> Duration:
    return parse_duration(text)


def rules(*items: Rule, granularity: Granularity = Granularity.ANY, step: int = 1) -> TypeRules:
    return TypeRules(granularity, step, tuple(items))


def check(
    candidate: BookingSpec,
    stored: BookingSpec | None = None,
    type_rules: TypeRules | None = None,
    *,
    now: datetime | None = None,
    calendars: Mapping[str, Calendar | None] | None = None,
    existing: Sequence[BookingSpec] = (),
    plugin_rule: Callable[[int, PluginRule, frozenset[str]], Sequence[Violation]] | None = None,
) -> list[Violation]:
    return check_type_rules(
        candidate,
        stored,
        type_rules or rules(),
        tz=BERLIN,
        now=now or local(2027, 1, 1),
        calendars=calendars if calendars is not None else {"r1": OFFICE_CALENDAR, "r2": None},
        existing=existing,
        holidays=NO_HOLIDAYS,
        plugin_rule=plugin_rule,
    )


def codes(violations: Sequence[Violation]) -> list[str]:
    return [violation.code for violation in violations]
