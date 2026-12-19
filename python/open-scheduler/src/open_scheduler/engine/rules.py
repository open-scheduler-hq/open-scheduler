"""Booking-type rules and blocked periods (spec §4).

Each check compares the booking as it would be saved (`candidate`) with the booking as stored (`stored`, None on a
create) and looks only at what the change moves or adds (spec §4.3): the endpoints it moves, and per resource the time
it adds. A booking that already breaks a rule can still be edited, as long as the edit doesn't add to the problem.
"""

from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import cast
from zoneinfo import ZoneInfo

from .calendars import Calendar, HolidayLookup, working_time
from .durations import Duration, add_duration
from .fields import FieldDef, FieldType, is_principal, principal_key
from .holidays import holiday_names
from .intervals import Interval, intersect, subtract
from .localtime import MINUTES_PER_DAY, at, local_date, local_minute, to_utc, zone
from .types import BookingSpec

__all__ = [
    "NO_RULES",
    "AllowedUsersRule",
    "BlockedPeriodSpec",
    "ConcurrentRule",
    "ContextRule",
    "DurationRule",
    "Granularity",
    "NoticeRule",
    "OnViolation",
    "OverlapRule",
    "PluginRule",
    "Rule",
    "Scope",
    "TypeRules",
    "Violation",
    "WorkingTimeRule",
    "added_time",
    "allowed_users_refusal",
    "applicable",
    "check_blocked",
    "check_type_rules",
    "on_grid",
    "rule_kind",
    "unavailable_rule",
]

_GAP_SEARCH = timedelta(hours=3)  # longer than any DST jump
_DAY = timedelta(days=1)
_INSTANT = timedelta(microseconds=1)


class Granularity(StrEnum):
    """Where a type's bookings may start and end, in the workspace's zone (spec §4.1)."""

    ANY = "any"
    MINUTE = "minute"
    HALF_DAY = "half_day"
    DAY = "day"


class OnViolation(StrEnum):
    REJECT = "reject"
    WARN = "warn"


class Scope(StrEnum):
    """What the working-time rule asks of a booking: all of it in working time, its start and its end there, or some
    working time in it (leave: a weekend inside one is fine, a weekend alone isn't)."""

    ENTIRE = "entire"
    ENDPOINTS = "endpoints"
    SOME = "some"


@dataclass(frozen=True, slots=True)
class DurationRule:
    """`end` no earlier than `start + min` and no later than `start + max`."""

    min: Duration | None
    max: Duration | None
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class NoticeRule:
    """`start` no earlier than `now + min` and no later than `now + max`."""

    min: Duration | None
    max: Duration | None
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class WorkingTimeRule:
    """Within each resource's working time: the whole booking, its endpoints, or some of it."""

    scope: Scope = Scope.ENTIRE
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class OverlapRule:
    """No other booking of these types (empty: the booking's own type) on the same resource at the same time."""

    booking_type_ids: frozenset[str] = frozenset()
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class PluginRule:
    """A rule of a plugin's kind (M4 spec §8): the kind's name and its params as stored. The plugins' rules check runs
    the kind's check; without the kind, the rule is `rule.unavailable`."""

    name: str
    params: Mapping[str, object]
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class ConcurrentRule:
    """At most `max` resources of a scope busy at once with bookings of these types (empty: the booking's own type)
    (M8 spec §2.4). `scope`: `workspace`, `group`, or `field` with `field` the key. Checked by the rules check through
    the workspace's read view (`context_rule`)."""

    max: int
    scope: str = "group"
    field: str | None = None
    booking_type_ids: frozenset[str] = frozenset()
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


@dataclass(frozen=True, slots=True)
class AllowedUsersRule:
    """The booking's user must be named, as a user or through a group, in the `principals` field `field` of each of its
    resources that has the field (M8 spec §2.5). `if_empty`: what an empty field means, `anyone` or `no_one`."""

    field: str
    if_empty: str = "anyone"
    on_violation: OnViolation = OnViolation.REJECT
    resource_ids: frozenset[str] = frozenset()  # only for these resources, replacing the type's rule (M10 spec §3.7)


ContextRule = ConcurrentRule | AllowedUsersRule  # the kinds checked through the workspace's read view (M8 spec §2.3)
Rule = DurationRule | NoticeRule | WorkingTimeRule | OverlapRule | ConcurrentRule | AllowedUsersRule | PluginRule


def allowed_users_refusal(
    rule: AllowedUsersRule,
    defs: Sequence[FieldDef],
    fields: Mapping[str, object],
    user_id: str,
    groups: Collection[str],
) -> bool | None:
    """Whether the rule refuses `user_id` (in `groups`) a resource with these field definitions and values: None when
    the resource's type has no `principals` field `rule.field`, so the rule doesn't apply. A value of the wrong shape
    counts as empty. What both the rule and the allowed-resources read call."""
    if not any(d.key == rule.field and d.type == FieldType.PRINCIPALS for d in defs):
        return None
    value = fields.get(rule.field)
    entries = cast(list[object], value) if isinstance(value, list) else []
    if not entries or not all(is_principal(entry) for entry in entries):
        return rule.if_empty == "no_one"
    named = {principal_key(cast(Mapping[str, object], entry)) for entry in entries}
    return not ({f"user:{user_id}"} | {f"group:{group}" for group in groups}) & named


def rule_kind(rule: Rule) -> str:
    """What a rule limited to resources replaces (M10 spec §3.7): its kind, and a plugin rule's name."""
    match rule:
        case DurationRule():
            return "duration"
        case NoticeRule():
            return "notice"
        case WorkingTimeRule():
            return "working_time"
        case OverlapRule():
            return "overlap"
        case ConcurrentRule():
            return "concurrent"
        case AllowedUsersRule():
            return "allowed_users"
        case PluginRule():
            return f"plugin:{rule.name}"


def applicable(rules: Sequence[Rule], resource_ids: Collection[str]) -> list[frozenset[str]]:
    """For each rule, the resources among `resource_ids` it covers (M10 spec §3.7): a limited rule its own, a rule
    without limits those no limited rule of its kind covers. Whether a rule covers a resource depends only on the
    rules, never on the booking's other resources."""
    limited: dict[str, set[str]] = {}
    for rule in rules:
        if rule.resource_ids:
            limited.setdefault(rule_kind(rule), set()).update(rule.resource_ids)
    ids = frozenset(resource_ids)
    return [
        ids & rule.resource_ids if rule.resource_ids else ids - limited.get(rule_kind(rule), set()) for rule in rules
    ]


@dataclass(frozen=True, slots=True)
class TypeRules:
    """A booking type's granularity, step and rules."""

    granularity: Granularity = Granularity.ANY
    minute_step: int = 1
    rules: tuple[Rule, ...] = ()


NO_RULES = TypeRules()


@dataclass(frozen=True, slots=True)
class BlockedPeriodSpec:
    """A blocked period: `[start, end)`, for some types (empty: all) on some resources (None: all of the tree)."""

    id: str
    name: str
    start: datetime
    end: datetime
    booking_type_ids: frozenset[str]
    resource_ids: frozenset[str] | None
    on_violation: OnViolation


@dataclass(frozen=True, slots=True)
class Violation:
    """A broken rule: its code, whether it rejects the booking, values for the message, and where it is.
    `overridable`: whether `override_rules` can save the booking anyway; None leaves it to the code (M3 spec §3.7)."""

    code: str
    reject: bool
    params: Mapping[str, object]
    path: tuple[str | int, ...]
    overridable: bool | None = None


def on_grid(t: datetime, granularity: Granularity, minute_step: int, tz: ZoneInfo) -> bool:
    """Whether `t` is on the type's grid in `tz` (spec §4.1).

    It is when its wall-clock time is a grid time (either occurrence, when clocks go back), or when it's where a DST
    gap moved a grid time it skipped (spec §2.3).
    """
    step = _step(granularity, minute_step)
    if step is None:
        return True
    _, minute, whole = local_minute(t, tz)
    if not whole:
        return False
    if minute % step == 0:
        return True
    try:
        before = (t - _GAP_SEARCH).astimezone(tz).utcoffset()
    except OverflowError:
        return False
    after = t.astimezone(tz).utcoffset()
    if before is None or after is None or after <= before:
        return False
    skipped = t.astimezone(tz).replace(tzinfo=None) - (after - before)
    return (skipped.hour * 60 + skipped.minute) % step == 0 and to_utc(skipped, tz) == t


# More than any zone's DST shift (Lord Howe's is 30 minutes, the rest at most 2 hours): how far a wall-clock line may
# sit from its moment.
_DST_REACH_MINUTES = 180


def round_up_to_grid(t: datetime, granularity: Granularity, minute_step: int, tz: ZoneInfo) -> datetime:
    """The first moment at or after `t` that is on the type's grid in `tz` (M8 spec §5.1, returning early with
    `release`); `t` itself when it's on the grid or the type has no grid.

    Each wall-clock grid line is tried at both its occurrences (the repeated hour's two passes) and, inside a DST gap,
    where the gap ends, as `on_grid` accepts; the lines start a few hours before `t`'s own, since its local time may be
    a fold's second pass. The earliest moment at or after `t` wins."""
    step = _step(granularity, minute_step)
    if step is None or on_grid(t, granularity, minute_step, tz):
        return t
    local = t.astimezone(tz).replace(tzinfo=None)
    midnight = local.replace(hour=0, minute=0, second=0, microsecond=0)
    elapsed = (local - midnight).total_seconds() / 60
    line = int((elapsed - _DST_REACH_MINUTES) // step)
    best: datetime | None = None
    while True:
        wall = midnight + timedelta(minutes=line * step)
        if best is not None and wall - timedelta(minutes=_DST_REACH_MINUTES) > best.astimezone(tz).replace(tzinfo=None):
            return best
        for fold in (0, 1):
            candidate = wall.replace(tzinfo=tz, fold=fold).astimezone(UTC)
            if (
                candidate >= t
                and (best is None or candidate < best)
                and on_grid(candidate, granularity, minute_step, tz)
            ):
                best = candidate
        line += 1


def grid_step_after(t: datetime, granularity: Granularity, minute_step: int, tz: ZoneInfo) -> datetime:
    """The first grid line strictly after `t` (a released booking's shortest end); for a type
    without a grid, one minute after `t`."""
    if _step(granularity, minute_step) is None:
        return t + timedelta(minutes=1)
    return round_up_to_grid(t + timedelta(microseconds=1), granularity, minute_step, tz)


def added_time(candidate: BookingSpec, stored: BookingSpec | None) -> dict[str, list[Interval]]:
    """Per resource of `candidate`, the time the change adds: all of it on a create, a type change or a new resource;
    otherwise the new range minus the stored one (spec §4.3)."""
    whole: list[Interval] = [(candidate.start, candidate.end)]
    if stored is None or stored.booking_type_id != candidate.booking_type_id:
        return {allocation.resource_id: list(whole) for allocation in candidate.allocations}
    before = {allocation.resource_id for allocation in stored.allocations}
    kept = subtract(whole, [(stored.start, stored.end)])
    return {
        allocation.resource_id: list(kept) if allocation.resource_id in before else list(whole)
        for allocation in candidate.allocations
    }


def check_type_rules(
    candidate: BookingSpec,
    stored: BookingSpec | None,
    rules: TypeRules,
    *,
    tz: ZoneInfo,
    now: datetime,
    calendars: Mapping[str, Calendar | None],
    existing: Sequence[BookingSpec],
    holidays: HolidayLookup = holiday_names,
    plugin_rule: Callable[[int, PluginRule, frozenset[str]], Sequence[Violation]] | None = None,
    context_rule: Callable[[int, ContextRule, frozenset[str]], Sequence[Violation]] | None = None,
) -> list[Violation]:
    """The type's granularity and rules, for what the change moves or adds (spec §4.1–4.3), in the type's list order.
    `plugin_rule(index, rule, covered)` gives a plugin rule's violations (M4 spec §8), `context_rule(index, rule,
    covered)` those of a rule that reads the workspace (M8 spec §2.3); without them, such rules are unavailable.

    Each rule applies to the booking's resources it covers (`applicable`, M10 spec §3.7): a rule covering none of them
    is skipped. The kinds checked here run on the booking narrowed to those resources, the stored booking narrowed to
    the resources the rule covered then (none: to the rule, the booking is new); the kinds that look across the
    booking (`concurrent`, `allowed_users`, plugins') get all of it and `covered`, and their findings at another
    resource are dropped. Findings keep the booking's own positions."""
    fresh = stored is None or stored.booking_type_id != candidate.booking_type_id
    start_moved = fresh or stored is None or candidate.start != stored.start
    end_moved = fresh or stored is None or candidate.end != stored.end
    found: list[Violation] = []
    grid = {"granularity": rules.granularity.value, "minute_step": rules.minute_step, "time_zone": tz.key}
    for name, moved, moment in (("start", start_moved, candidate.start), ("end", end_moved, candidate.end)):
        if moved and not on_grid(moment, rules.granularity, rules.minute_step, tz):
            found.append(Violation("booking.misaligned", True, dict(grid), (name,)))
    ids = [a.resource_id for a in candidate.allocations]
    held = [] if stored is None or fresh else [a.resource_id for a in stored.allocations]
    reach, was = applicable(rules.rules, ids), applicable(rules.rules, held)
    context = _Context(tz, now, calendars, existing, holidays, plugin_rule, context_rule)
    for index, rule in enumerate(rules.rules):
        covered = reach[index]
        if not ids:  # a booking without resources (refused before): the rules without limits, as before
            if not rule.resource_ids:
                found.extend(_rule_violations(index, rule, candidate, stored, covered, context))
            continue
        if not covered:
            continue
        if isinstance(rule, DurationRule | NoticeRule | WorkingTimeRule | OverlapRule):
            whole = covered == frozenset(ids) and (fresh or was[index] == frozenset(held))
            if whole:
                found.extend(_rule_violations(index, rule, candidate, stored, covered, context))
                continue
            narrowed = _narrowed(candidate, covered)
            assert narrowed is not None
            before = stored if fresh else _narrowed(stored, was[index])
            positions = [i for i, resource_id in enumerate(ids) if resource_id in covered]
            for violation in _rule_violations(index, rule, narrowed, before, covered, context):
                found.append(_at(violation, positions))
        else:
            outside = {i for i, resource_id in enumerate(ids) if resource_id not in covered}
            for violation in _rule_violations(index, rule, candidate, stored, covered, context):
                if not _names(violation, outside):
                    found.append(violation)
    return found


@dataclass(frozen=True, slots=True)
class _Context:
    tz: ZoneInfo
    now: datetime
    calendars: Mapping[str, Calendar | None]
    existing: Sequence[BookingSpec]
    holidays: HolidayLookup
    plugin_rule: Callable[[int, PluginRule, frozenset[str]], Sequence[Violation]] | None
    context_rule: Callable[[int, ContextRule, frozenset[str]], Sequence[Violation]] | None


def _rule_violations(
    index: int, rule: Rule, candidate: BookingSpec, stored: BookingSpec | None, covered: frozenset[str], c: _Context
) -> list[Violation]:
    """One rule's violations for what the change moves or adds of `candidate` against `stored` (spec §4.3)."""
    fresh = stored is None or stored.booking_type_id != candidate.booking_type_id
    start_moved = fresh or stored is None or candidate.start != stored.start
    end_moved = fresh or stored is None or candidate.end != stored.end
    reject = rule.on_violation is OnViolation.REJECT
    found: list[Violation] = []
    match rule:
        case DurationRule():
            if start_moved or end_moved:
                found.extend(_duration(rule, candidate, c.tz, reject))
        case NoticeRule():
            if stored is None or candidate.start != stored.start:
                found.extend(_notice(rule, candidate, c.now, c.tz, reject))
        case WorkingTimeRule():
            added = added_time(candidate, stored)
            known: set[str] = set() if fresh or stored is None else {a.resource_id for a in stored.allocations}
            for position, allocation in enumerate(candidate.allocations):
                calendar = c.calendars.get(allocation.resource_id)
                if calendar is None:
                    continue
                new = allocation.resource_id not in known
                if rule.scope is Scope.ENTIRE:
                    stretch = _outside(calendar, added.get(allocation.resource_id, []), c.holidays)
                elif rule.scope is Scope.SOME:
                    before = None if new or stored is None else (stored.start, stored.end)
                    grows = bool(added.get(allocation.resource_id))
                    stretch = _without_work(calendar, (candidate.start, candidate.end), before, grows, c.holidays)
                else:
                    stretch = _closed_endpoint(calendar, candidate, new or start_moved, new or end_moved, c.holidays)
                if stretch is not None:
                    params = {"resource_id": allocation.resource_id, "scope": rule.scope.value}
                    params |= {"start": stretch[0], "end": stretch[1]}
                    found.append(Violation("booking.outside_working_time", reject, params, ("resources", position)))
        case OverlapRule():
            found.extend(_overlap(rule, candidate, added_time(candidate, stored), c.existing, reject))
        case ConcurrentRule() | AllowedUsersRule():
            if c.context_rule is not None:
                found.extend(c.context_rule(index, rule, covered))
            else:
                found.extend(unavailable_rule(rule, candidate, stored))
        case PluginRule():
            if c.plugin_rule is not None:
                found.extend(c.plugin_rule(index, rule, covered))
            else:
                found.extend(unavailable_rule(rule, candidate, stored))
    return found


def _narrowed(booking: BookingSpec | None, keep: frozenset[str]) -> BookingSpec | None:
    """The booking on `keep`'s resources only; None when none of its resources is left (to a rule, a new booking)."""
    if booking is None:
        return None
    allocations = tuple(a for a in booking.allocations if a.resource_id in keep)
    return replace(booking, allocations=allocations) if allocations else None


def _at(violation: Violation, positions: Sequence[int]) -> Violation:
    """A finding on a narrowed booking at the original booking's position."""
    path = violation.path
    if len(path) >= 2 and path[0] == "resources" and isinstance(path[1], int):
        return replace(violation, path=("resources", positions[path[1]], *path[2:]))
    return violation


def _names(violation: Violation, positions: Collection[int]) -> bool:
    """Whether the finding is at one of these positions of the booking's resources."""
    path = violation.path
    return len(path) >= 2 and path[0] == "resources" and path[1] in positions


def unavailable_rule(
    rule: PluginRule | ContextRule, candidate: BookingSpec, stored: BookingSpec | None
) -> list[Violation]:
    """A plugin rule that can't be checked — no active plugin has its kind, or the kind refuses its params — is
    `rule.unavailable`: it rejects or warns as the rule says, and `override_rules` can override it (M4 spec §8).
    A change that leaves the booking as every rule sees it (a new description, other field values) passes: no rule
    could find anything new in it (M2 spec §4.3)."""
    if stored is not None and candidate == stored:
        return []
    reject = rule.on_violation is OnViolation.REJECT
    match rule:
        case PluginRule():
            name = rule.name
        case ConcurrentRule():
            name = "concurrent"
        case AllowedUsersRule():
            name = "allowed_users"
    return [Violation("rule.unavailable", reject, {"name": name}, (), overridable=True)]


def check_blocked(
    candidate: BookingSpec, stored: BookingSpec | None, periods: Sequence[BlockedPeriodSpec]
) -> list[Violation]:
    """Blocked periods that the time the change adds falls into: one violation per period (spec §4.4)."""
    added = added_time(candidate, stored)
    found: list[Violation] = []
    for period in periods:
        if period.booking_type_ids and candidate.booking_type_id not in period.booking_type_ids:
            continue
        for index, allocation in enumerate(candidate.allocations):
            resource_id = allocation.resource_id
            if period.resource_ids is not None and resource_id not in period.resource_ids:
                continue
            if intersect(added.get(resource_id, []), [(period.start, period.end)]):
                params = {"blocked_period_id": period.id, "name": period.name, "start": period.start}
                params |= {"end": period.end, "resource_id": resource_id}
                reject = period.on_violation is OnViolation.REJECT
                found.append(Violation("booking.blocked", reject, params, ("resources", index)))
                break
    return found


def _step(granularity: Granularity, minute_step: int) -> int | None:
    match granularity:
        case Granularity.ANY:
            return None
        case Granularity.MINUTE:
            return minute_step
        case Granularity.HALF_DAY:
            return MINUTES_PER_DAY // 2
        case Granularity.DAY:
            return MINUTES_PER_DAY


def _plus(t: datetime, duration: Duration, tz: ZoneInfo, reading: datetime | None = None) -> datetime | None:
    """`t + duration`, or None past year 9999: a bound that can't be reached isn't broken."""
    try:
        return add_duration(t, duration, tz, reading=reading)
    except OverflowError:
        return None


def _skipped_from(t: datetime, tz: ZoneInfo) -> datetime | None:
    """Where the clocks jump forward at `t`, the naive wall-clock time the skipped stretch began; otherwise None.

    A grid time inside the gap lands on `t` (spec §2.3), so `t` stands for every time from there: a day that a gap at
    midnight starts at 01:00 still starts at 00:00.
    """
    try:
        before = (t - _INSTANT).astimezone(tz).utcoffset()
    except OverflowError:
        return None
    local = t.astimezone(tz)
    after = local.utcoffset()
    if before is None or after is None or after <= before:
        return None
    return local.replace(tzinfo=None) - (after - before)


def _duration(rule: DurationRule, candidate: BookingSpec, tz: ZoneInfo, reject: bool) -> list[Violation]:
    """`min` counts from the earliest wall-clock time the start stands for, `max` from the one the clocks show."""
    found: list[Violation] = []
    earliest = _skipped_from(candidate.start, tz)
    if rule.min is not None and (bound := _plus(candidate.start, rule.min, tz, earliest)) and candidate.end < bound:
        found.append(Violation("booking.too_short", reject, {"min": rule.min.text}, ("end",)))
    if rule.max is not None and (bound := _plus(candidate.start, rule.max, tz)) and candidate.end > bound:
        found.append(Violation("booking.too_long", reject, {"max": rule.max.text}, ("end",)))
    return found


def _notice(rule: NoticeRule, candidate: BookingSpec, now: datetime, tz: ZoneInfo, reject: bool) -> list[Violation]:
    found: list[Violation] = []
    if rule.min is not None and (bound := _plus(now, rule.min, tz)) and candidate.start < bound:
        found.append(Violation("booking.too_soon", reject, {"min": rule.min.text}, ("start",)))
    if rule.max is not None and (bound := _plus(now, rule.max, tz)) and candidate.start > bound:
        found.append(Violation("booking.too_far_ahead", reject, {"max": rule.max.text}, ("start",)))
    return found


def _outside(calendar: Calendar, pieces: list[Interval], holidays: HolidayLookup) -> Interval | None:
    """The first stretch of `pieces` outside the calendar's working time."""
    if not pieces:
        return None
    outside = subtract(pieces, working_time(calendar, pieces[0][0], pieces[-1][1], holidays))
    return outside[0] if outside else None


def _without_work(
    calendar: Calendar, booked: Interval, before: Interval | None, grows: bool, holidays: HolidayLookup
) -> Interval | None:
    """The whole booking, when none of it is working time and the change is why: the booking (or this resource in it)
    is new, the change adds time (`grows`), or it takes away the working time there was `before`."""
    if booked == before:
        return None
    if working_time(calendar, *booked, holidays):
        return None
    if before is None or grows or working_time(calendar, *before, holidays):
        return booked
    return None


def _closed_endpoint(
    calendar: Calendar, candidate: BookingSpec, start: bool, end: bool, holidays: HolidayLookup
) -> Interval | None:
    """The non-working stretch, within its local day, around the first checked endpoint that's outside working time.

    A start must lie in working time; an end may also fall exactly when working time starts or ends.
    """
    for checked, moment, is_end in ((start, candidate.start, False), (end, candidate.end, True)):
        if not checked:
            continue
        near = working_time(calendar, moment - _DAY, moment + _DAY, holidays)
        if any((a <= moment <= b) if is_end else (a <= moment < b) for a, b in near):
            continue
        tz = zone(calendar.time_zone)
        day = local_date(moment - _INSTANT if is_end else moment, tz)
        span = (at(day, 0, tz), at(day, MINUTES_PER_DAY, tz))
        working = working_time(calendar, *span, holidays)
        for a, b in subtract([span], working):
            if (a < moment <= b) if is_end else (a <= moment < b):
                return (a, b)
        return (moment, moment)
    return None


def _overlap(
    rule: OverlapRule,
    candidate: BookingSpec,
    added: Mapping[str, list[Interval]],
    existing: Sequence[BookingSpec],
    reject: bool,
) -> list[Violation]:
    types = rule.booking_type_ids or frozenset({candidate.booking_type_id})
    found: list[Violation] = []
    for index, allocation in enumerate(candidate.allocations):
        resource_id = allocation.resource_id
        pieces = added.get(resource_id, [])
        if not pieces:
            continue
        hits = [
            other
            for other in existing
            if other.id != candidate.id
            and other.active
            and other.booking_type_id in types
            and any(a.resource_id == resource_id for a in other.allocations)
            and intersect(pieces, [(other.start, other.end)])
        ]
        if hits:
            first = intersect(pieces, [(other.start, other.end) for other in hits])[0]
            params = {"resource_id": resource_id, "start": first[0], "end": first[1]}
            params |= {"booking_ids": sorted(other.id for other in hits)}
            found.append(Violation("booking.overlap", reject, params, ("resources", index)))
    return found
