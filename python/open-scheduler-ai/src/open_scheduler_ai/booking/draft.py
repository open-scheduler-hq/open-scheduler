"""The draft from the model's answer (M9 spec §4.1; part C plan, decisions 5–7, 10, 11). The answer has already been
checked against `ANSWER_SCHEMA`; this checks what the schema can't (ids, dates, repeats) and places the times as the
booking form does, so the form, the check and the line agree."""

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Any, Final, Literal, cast
from zoneinfo import ZoneInfo

from open_scheduler.engine.localtime import at, reach, to_utc
from open_scheduler.engine.recurrence import RuleError, SeriesEmpty, SeriesTooLong, expand, parse_rule

from .context import BookableResource, BookableType, BookingContext

__all__ = ["Choice", "Draft", "ModelQuestion", "Unclear", "form_rule", "make_draft"]

Reason = Literal["unknown_id", "refused", "time", "repeat"]

_DATE: Final = re.compile(r"(\d{4})-(\d{2})-(\d{2})")
_DATE_TIME: Final = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00)?")  # zero seconds, as models write
_YEARS: Final = range(1900, 3000)  # placing a day near year 1 or 9999 overflows (review of M9 part C)
_WEEKDAYS: Final = ("MO", "TU", "WE", "TH", "FR", "SA", "SU")
_NOON: Final = 720
_FIRST_COUNT: Final = 10  # the form's own first count (repeat.ts)
_MAX_COUNT: Final = 500
_MAX_INTERVAL: Final = 999
_MAX_DESCRIPTION: Final = 10_000
_MAX_QUESTION: Final = 500
_MAX_CHOICES: Final = 6
_MAX_LABEL: Final = 100
_MAX_CHOICE_TEXT: Final = 500


@dataclass(frozen=True)
class Draft:
    booking_type_id: str
    resources: list[dict[str, object]]  # {resource_id[, amount]}: no amount means the type's default
    start: datetime  # UTC
    end: datetime
    rule: str | None = None
    tentative: bool = False
    description: str | None = None


@dataclass(frozen=True)
class Unclear:
    """An answer the server can't turn into a draft: its own question, `ai.booking_unclear` with this reason."""

    reason: Reason


@dataclass(frozen=True)
class Choice:
    label: str
    text: str


@dataclass(frozen=True)
class ModelQuestion:
    text: str
    choices: list[Choice] = field(default_factory=list[Choice])


def _text(value: object) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def _question(answer: Mapping[str, Any]) -> ModelQuestion | None:
    text = _text(answer.get("question"))
    if text is None:
        return None
    choices: list[Choice] = []
    for item in cast(Sequence[Mapping[str, Any]], answer.get("choices") or ())[:_MAX_CHOICES]:
        label, said = _text(item.get("label")), _text(item.get("text"))
        if label and said:
            choices.append(Choice(label[:_MAX_LABEL], said[:_MAX_CHOICE_TEXT]))
    return ModelQuestion(text[:_MAX_QUESTION], choices)


def _local(value: object) -> tuple[date, time | None] | None:
    """`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:00]`, as a date and maybe a time of day, in the years 1900–2999; None for
    anything else."""
    if not isinstance(value, str):
        return None
    try:
        if match := _DATE_TIME.fullmatch(value):
            year, month, day, hour, minute = map(int, match.groups())
            found = date(year, month, day), time(hour, minute)
        elif match := _DATE.fullmatch(value):
            found = date(*map(int, match.groups())), None
        else:
            return None
    except ValueError:
        return None
    return found if found[0].year in _YEARS else None


def _whole(value: object) -> object:
    """A whole number written as a decimal (`1.0`, which models write) as the int; anything else as it is."""
    return int(value) if isinstance(value, float) and value.is_integer() else value


def _days(
    kind: BookableType, first: date, last: date, halves: tuple[object, object], tz: ZoneInfo
) -> tuple[datetime, datetime]:
    start_half, end_half = halves if kind.granularity == "half_day" else (None, None)
    start = at(first, _NOON if start_half == "pm" else 0, tz)
    end = at(last, _NOON, tz) if end_half == "am" else at(last + timedelta(days=1), 0, tz)
    return start, end


def _wall(day: date, minute: int) -> datetime:
    return datetime.combine(day, time()) + timedelta(minutes=minute)


def _times(
    kind: BookableType, first: tuple[date, time | None], last: tuple[date, time | None] | None, tz: ZoneInfo
) -> tuple[datetime, datetime]:
    """A timed type's interval: times of day forward by a gap (the form's `instantOf`), a date alone the whole day, no
    end an hour on; on the type's step, start down and end up, on the wall clock."""
    step = kind.minute_step if kind.granularity == "minute" and kind.minute_step > 1 else 1
    day, at_time = first
    if at_time is None:
        start_wall = _wall(day, 0)
    else:
        minute = at_time.hour * 60 + at_time.minute
        start_wall = _wall(day, minute - minute % step)
    if last is None:
        if at_time is None:
            end_wall = _wall(day + timedelta(days=1), 0)
        else:
            end = to_utc(start_wall, tz) + timedelta(hours=1)
            end_wall = end.astimezone(tz).replace(tzinfo=None)
    elif last[1] is None:
        end_wall = _wall(last[0] + timedelta(days=1), 0)
    else:
        end_wall = datetime.combine(last[0], last[1])
    elapsed = end_wall.hour * 60 + end_wall.minute
    if elapsed % step:
        end_wall += timedelta(minutes=step - elapsed % step)
    start, end = to_utc(start_wall, tz), to_utc(end_wall, tz)
    if end <= start:  # a start the clocks skipped, forward past the end: start where they jump instead
        start = reach(start_wall, tz)
    return start, end


def form_rule(repeat: Mapping[str, Any], start_day: date) -> str | Unclear:
    """The rule the form's Repeat section shows for the answer's `repeat` (decision 6), as `parse_rule`'s canonical
    text; `Unclear("repeat")` for one it can't."""
    unclear = Unclear("repeat")
    freq = repeat.get("freq")
    interval = _whole(repeat.get("interval", 1))
    if not isinstance(interval, int) or not 1 <= interval <= _MAX_INTERVAL:
        return unclear
    until, count = repeat.get("until"), _whole(repeat.get("count"))
    if until is not None and count is not None:
        return unclear
    parts: list[str] = []
    if freq == "daily":
        parts.append("FREQ=DAILY")
    elif freq == "weekly":
        listed = {d for d in cast(Sequence[str], repeat.get("by_day") or ()) if d in _WEEKDAYS}
        days = [d for d in _WEEKDAYS if d in listed] or [_WEEKDAYS[start_day.weekday()]]
        parts += ["FREQ=WEEKLY", f"BYDAY={','.join(days)}"]
    elif freq == "monthly":
        day = repeat.get("month_day")
        day = start_day.day if day is None else day
        if interval != 1 or not isinstance(day, int) or not 1 <= day <= 31:
            return unclear
        parts += ["FREQ=MONTHLY", f"BYMONTHDAY={day}"]
    else:
        return unclear
    if interval != 1:
        parts.append(f"INTERVAL={interval}")
    if until is not None:
        found = _local(until)
        if found is None or found[1] is not None or found[0] < start_day:
            return unclear
        parts.append(f"UNTIL={found[0]:%Y%m%d}")
    else:
        count = _FIRST_COUNT if count is None else count
        if not isinstance(count, int) or not 1 <= count <= _MAX_COUNT:
            return unclear
        parts.append(f"COUNT={count}")
    try:
        return parse_rule(";".join(parts)).text
    except RuleError:
        return unclear


# The API's amounts: 4 decimals, 12 digits (review M9C I1).
_AMOUNT_PLACES: Final = 4
_AMOUNT_LIMIT: Final = 1e8


def _amount(resource: BookableResource, kind: BookableType, amount: object) -> float | Unclear | None:
    """The amount kept: only where the form shows one for this type (its `amountShown`, review M9C I4), rounded."""
    if resource.capacity is None or not isinstance(amount, int | float) or isinstance(amount, bool) or amount <= 0:
        return None
    if resource.capacity == 1 and kind.default_amount in (None, 1):
        return None
    if not math.isfinite(amount) or amount >= _AMOUNT_LIMIT:
        return Unclear("refused")
    return round(float(amount), _AMOUNT_PLACES) or None


def _resources(
    answer: Mapping[str, Any], context: BookingContext, kind: BookableType
) -> list[dict[str, object]] | Unclear:
    type_id = kind.id
    chosen: list[dict[str, object]] = []
    seen: set[str] = set()
    for item in cast(Sequence[Mapping[str, Any]], answer.get("resources") or ()):
        resource = context.resource(str(item.get("id")))
        if resource is None:
            return Unclear("unknown_id")
        if type_id in resource.not_for:
            return Unclear("refused")
        if resource.id in seen:
            continue
        seen.add(resource.id)
        allocation: dict[str, object] = {"resource_id": resource.id}
        amount = _amount(resource, kind, item.get("amount"))
        if isinstance(amount, Unclear):
            return amount
        if amount is not None:
            allocation["amount"] = amount
        chosen.append(allocation)
    if not chosen and context.own is not None:
        own = context.resource(context.own)
        if own is not None and type_id not in own.not_for:
            chosen.append({"resource_id": own.id})
    return chosen


def make_draft(answer: Mapping[str, Any], context: BookingContext) -> Draft | Unclear | ModelQuestion:
    """The draft the answer proposes, the model's own question, or the server's (decision 7)."""
    if (question := _question(answer)) is not None:
        return question
    kind = context.type(str(answer.get("booking_type")))
    if kind is None:
        return Unclear("unknown_id")
    resources = _resources(answer, context, kind)
    if isinstance(resources, Unclear):
        return resources
    first = _local(answer.get("start"))
    last = None if answer.get("end") is None else _local(answer.get("end"))
    if first is None or (answer.get("end") is not None and last is None):
        return Unclear("time")
    tz = ZoneInfo(context.workspace.time_zone)
    if kind.granularity in ("day", "half_day"):
        end_half = answer.get("end_half")
        if last is None and end_half is None:
            end_half = answer.get("start_half")
        start, end = _days(kind, first[0], (last or first)[0], (answer.get("start_half"), end_half), tz)
    else:
        start, end = _times(kind, first, last, tz)
    rule: str | None = None
    if answer.get("repeat") is not None:
        found = form_rule(cast(Mapping[str, Any], answer["repeat"]), first[0])
        if isinstance(found, Unclear):
            return found
        rule = found
        if end > start:
            try:
                occurrences = expand(parse_rule(rule), start, end, tz)
            except (SeriesEmpty, SeriesTooLong):
                return Unclear("repeat")
            start, end = occurrences[0].start, occurrences[0].end
    description = _text(answer.get("description"))
    return Draft(
        booking_type_id=kind.id,
        resources=resources,
        start=start,
        end=end,
        rule=rule,
        tentative=bool(answer.get("tentative")) and kind.tentative,
        description=description[:_MAX_DESCRIPTION] if description else None,
    )
