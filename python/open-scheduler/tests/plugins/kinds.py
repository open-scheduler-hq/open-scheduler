"""The library's test plugin `kinds` (M4 spec, part B): the field type `kinds.code` (an upper-case code, its pattern a
setting) and the rule kind `kinds.weekdays` (only on these weekdays), with English and German messages. Tests pass it in
`plugins=` where they need it; a scheduler without it sees its types and rules as unavailable."""

import re
from datetime import timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator

from open_scheduler.plugins import CustomFieldType, RuleCheck, RuleKind, RuleViolation, hookimpl

__all__ = ["CODE", "DAYS", "KINDS", "MESSAGES", "WEEKDAYS", "CodeSettings", "Day", "KindsPlugin", "WeekdayParams"]

Day = Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DAYS: tuple[Day, ...] = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


class CodeSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: str = Field(default=r"[A-Z]{2,5}-[0-9]+", max_length=100)

    @field_validator("pattern")
    @classmethod
    def _compiles(cls, value: str) -> str:
        try:
            re.compile(value)
        except re.error as error:  # not a ValueError: Pydantic would let it through
            raise ValueError(f"not a regular expression: {error}") from None
        return value


def check_code(value: object, settings: CodeSettings) -> tuple[str, dict[str, object]] | None:
    """A string of at most 100 characters that matches the pattern."""
    if not isinstance(value, str) or len(value) > 100 or re.fullmatch(settings.pattern, value) is None:
        return "kinds.code.invalid", {"pattern": settings.pattern}
    return None


class WeekdayParams(BaseModel):
    """`days`, kept in week order without repeats: a type stores its params as this model gives them."""

    model_config = ConfigDict(extra="forbid")

    days: list[Day] = Field(min_length=1, max_length=7)

    @field_validator("days")
    @classmethod
    def _in_week_order(cls, value: list[Day]) -> list[Day]:
        return sorted(set(value), key=DAYS.index)


def check_weekdays(rule: RuleCheck) -> list[RuleViolation]:
    """Every local day the booking touches is one of `days`. Like the core's rules, it checks only what the change
    moves: an update that keeps the times and the type passes."""
    check = rule.booking
    candidate, stored = check.candidate, check.stored
    if (
        stored is not None
        and stored.booking_type_id == candidate.booking_type_id
        and (stored.start, stored.end) == (candidate.start, candidate.end)
    ):
        return []
    zone = ZoneInfo(check.time_zone)
    day = candidate.start.astimezone(zone).date()
    last = (candidate.end - timedelta(microseconds=1)).astimezone(zone).date()
    params: WeekdayParams = rule.params
    allowed = {DAYS.index(name) for name in params.days}
    for _ in range(7):  # a week touches every weekday
        if day.weekday() not in allowed:
            return [RuleViolation("kinds.weekdays.outside", {"days": list(params.days)}, ("start",))]
        if day >= last:
            break
        day += timedelta(days=1)
    return []


CODE = CustomFieldType("kinds.code", check_code, CodeSettings)
WEEKDAYS = RuleKind("kinds.weekdays", WeekdayParams, check_weekdays)
MESSAGES: dict[str, dict[str, str]] = {
    "en": {"kinds.code.invalid": "A code like {pattern}", "kinds.weekdays.outside": "Only on {days}"},
    "de": {"kinds.code.invalid": "Ein Code wie {pattern}"},
}


class KindsPlugin:
    OPEN_SCHEDULER_NAME = "kinds"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [CODE]

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [WEEKDAYS]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES


KINDS = KindsPlugin()
