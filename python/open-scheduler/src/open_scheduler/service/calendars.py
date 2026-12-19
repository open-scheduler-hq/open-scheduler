"""Calendar operations (M2 spec §3). Calendars belong to the tenant, like resources: writes need `tenant.admin`,
reads a signed-in user. Also how other services read calendars: a resource's calendar, chains, resolved calendars.

Locks: a write that sets or changes a parent, changes a zone, or deletes a calendar locks all of the tenant's calendars
first (`Database.lock_calendars`), so such writes take turns. Resources and resource types read the calendar they name
with `FOR KEY SHARE`, so a delete that is running finishes first and they see what it left.
"""

import uuid
from collections.abc import Iterable, Mapping, Sequence
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select

from ..engine.calendars import (
    MAX_CHAIN,
    CalendarException,
    CalendarLevel,
    Hours,
    WeekPattern,
    localized,
    non_working,
    resolve,
    working_time,
)
from ..engine.calendars import Calendar as ResolvedCalendar
from ..engine.fields import Issue
from ..engine.holidays import HolidayRegion, unknown_part
from ..errors import InUse, NotFound
from ..hooks import Write
from ..schemas import (
    CalendarExceptionIn,
    CalendarIn,
    CalendarOut,
    CalendarPatch,
    HolidayRegionIn,
    HoursIn,
    IntervalOut,
    NonWorkingOut,
    Page,
    WeekPatternIn,
    WorkingTimeOut,
)
from ..storage.models import Calendar, Resource, ResourceType
from ..storage.tenant import OSSession
from . import events
from .context import (
    Context,
    check_calendar_window,
    check_filters,
    ensure_external_id_free,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import calendar_out
from .write_targets import changed_keys

__all__ = [
    "DAY_NAMES",
    "Calendars",
    "calendar_level",
    "calendar_levels",
    "placement_issues",
    "resolved_calendars",
    "resource_calendar_id",
]

DAY_NAMES = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
_CONTENT = ("weeks", "holidays", "exceptions")


class Calendars:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(self, *, limit: int = 100, cursor: str | None = None, external_id: str | None = None) -> Page[CalendarOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            base = select(Calendar)
            if external_id is not None:
                base = base.where(Calendar.external_id == external_id)
            return paginate(s, base, Calendar, limit=limit, cursor=cursor, convert=calendar_out)

    def get(self, id: uuid.UUID) -> CalendarOut:
        with self._ctx.read() as s:
            return calendar_out(get_or_404(s, Calendar, id))

    def create(self, data: CalendarIn) -> CalendarOut:
        with self._ctx.write() as s:
            target = Write(op="create", record=None, body=data, changes=frozenset(data.model_fields_set))
            self._ctx.authorize("calendar.write", target)  # M10 spec §3.1
            issues = [
                *_week_issues(data.weeks),
                *_region_issues(data.holidays),
                *_exception_issues(data.exceptions),
                *_zone_issues(data.parent_id, data.time_zone),
            ]
            if data.parent_id is not None:
                self._ctx.db.lock_calendars(s)
                if lookup(s, Calendar, data.parent_id, ("parent_id",), issues) is not None:
                    issues.extend(placement_issues(s, None, data.parent_id))
            raise_issues(issues)
            ensure_external_id_free(s, Calendar, data.external_id)
            row = Calendar(
                name=data.name,
                parent_id=data.parent_id,
                time_zone=data.time_zone,
                weeks=_dump(data.weeks),
                holidays=_dump(data.holidays),
                exceptions=_dump(data.exceptions),
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(row)
            s.flush()
            out = calendar_out(row)
            events.created(s, "calendar", out, workspace_id=None)
            return out

    def update(self, id: uuid.UUID, patch: CalendarPatch) -> CalendarOut:
        with self._ctx.write() as s:
            row = get_or_404(s, Calendar, id)
            changes = patch.changes()
            stored = calendar_out(row)
            target = Write(op="update", record=stored, body=patch, changes=changed_keys(changes, stored))
            self._ctx.authorize("calendar.write", target)  # M10 spec §3.1
            if "parent_id" in changes or "time_zone" in changes:
                self._ctx.db.lock_calendars(s)  # the zone rule reads the parent, and parents change in turn
                fresh = s.get(Calendar, id, populate_existing=True)
                if fresh is None:
                    raise NotFound(f"Calendar {id} not found")
                row = fresh
            before = calendar_out(row)
            issues: list[Issue] = []
            if patch.weeks is not None:
                issues.extend(_week_issues(patch.weeks))
            if patch.holidays is not None:
                issues.extend(_region_issues(patch.holidays))
            if patch.exceptions is not None:
                issues.extend(_exception_issues(patch.exceptions))
            parent_id: uuid.UUID | None = changes.get("parent_id", row.parent_id)
            issues.extend(_zone_issues(parent_id, changes.get("time_zone", row.time_zone)))
            if (
                parent_id is not None
                and parent_id != row.parent_id
                and lookup(s, Calendar, parent_id, ("parent_id",), issues) is not None
            ):
                issues.extend(placement_issues(s, row.id, parent_id))
            raise_issues(issues)
            if "external_id" in changes:
                ensure_external_id_free(s, Calendar, changes["external_id"], row.id)
            for name, value in changes.items():
                setattr(row, "meta" if name == "metadata" else name, _dump(value) if name in _CONTENT else value)
            s.flush()
            out = calendar_out(row)
            events.updated(s, "calendar", before, out, workspace_id=None)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            stored = calendar_out(get_or_404(s, Calendar, id))
            self._ctx.authorize("calendar.write", Write(op="delete", record=stored))  # M10 spec §3.1
            self._ctx.db.lock_calendars(s)  # no change of parents, and no new reference to it, runs meanwhile
            for used_by, statement in (
                ("resource", select(Resource.id).where(Resource.calendar_id == id)),
                ("resource_type", select(ResourceType.id).where(ResourceType.calendar_id == id)),
                ("calendar", select(Calendar.id).where(Calendar.parent_id == id)),
            ):
                if s.scalar(statement.limit(1)) is not None:
                    raise InUse(
                        f"a {used_by.replace('_', ' ')} still uses this calendar",
                        code="calendar.in_use",
                        params={"used_by": used_by},
                    )
            row = s.get(Calendar, id, populate_existing=True)
            if row is None:
                raise NotFound(f"Calendar {id} not found")
            events.deleted(s, "calendar", calendar_out(row), workspace_id=None)
            s.delete(row)

    def working_time(
        self, id: uuid.UUID, *, start: datetime, end: datetime, locale: str | None = None
    ) -> WorkingTimeOut:
        """The calendar's working and non-working time in `[start, end)`, resolved with its ancestors; holiday names
        in the language that matches `locale` (spec §3.3, §3.6)."""
        start, end = check_calendar_window(start, end)
        with self._ctx.read() as s:
            get_or_404(s, Calendar, id)
            calendar = resolve(calendar_levels(s, id))
        holidays = localized(locale)
        return WorkingTimeOut(
            calendar_id=id,
            time_zone=calendar.time_zone,
            working=[IntervalOut(start=a, end=b) for a, b in working_time(calendar, start, end, holidays)],
            non_working=[
                NonWorkingOut(calendar_id=id, start=part.start, end=part.end, kind=part.kind, name=part.name)
                for part in non_working(calendar, start, end, holidays)
            ],
        )


# --- reading calendars ------------------------------------------------------------------------------------------------


def resource_calendar_id(resource: Resource) -> uuid.UUID | None:
    """The calendar a resource uses: its own, otherwise its type's, otherwise none (spec §3.4)."""
    return resource.calendar_id if resource.calendar_id is not None else resource.resource_type.calendar_id


def calendar_levels(s: OSSession, id: uuid.UUID) -> list[CalendarLevel]:
    """The calendar and its ancestors, nearest first, at most `MAX_CHAIN` of them; [] if it doesn't exist."""
    levels: list[CalendarLevel] = []
    current: uuid.UUID | None = id
    while current is not None and len(levels) < MAX_CHAIN:
        row = s.get(Calendar, current)
        if row is None:
            break
        levels.append(calendar_level(row))
        current = row.parent_id
    return levels


def resolved_calendars(s: OSSession, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, ResolvedCalendar]:
    """Each calendar of `ids` that exists, resolved with its ancestors. One query per level of the chains."""
    wanted = set(ids)
    rows: dict[uuid.UUID, Calendar] = {}
    frontier = set(wanted)
    for _ in range(MAX_CHAIN):
        missing = frontier - rows.keys()
        if not missing:
            break
        found = list(s.scalars(select(Calendar).where(Calendar.id.in_(sorted(missing)))))
        rows.update((row.id, row) for row in found)
        frontier = {row.parent_id for row in found if row.parent_id is not None}
    resolved: dict[uuid.UUID, ResolvedCalendar] = {}
    for id in wanted:
        chain: list[CalendarLevel] = []
        row = rows.get(id)
        while row is not None and len(chain) < MAX_CHAIN:
            chain.append(calendar_level(row))
            row = rows.get(row.parent_id) if row.parent_id is not None else None
        if chain:
            resolved[id] = resolve(chain)
    return resolved


def calendar_level(row: Calendar) -> CalendarLevel:
    """A stored calendar as the engine reads it (the JSON our writes store, see `_dump`)."""
    return CalendarLevel(
        id=str(row.id),
        parent_id=str(row.parent_id) if row.parent_id is not None else None,
        time_zone=row.time_zone,
        weeks=tuple(_week(item) for item in row.weeks),
        holidays=tuple(_region(item) for item in row.holidays),
        exceptions=tuple(_exception(item) for item in row.exceptions),
    )


def _minutes(text: str) -> int:
    return int(text[:2]) * 60 + int(text[3:5])


def _hours(items: Sequence[Mapping[str, Any]]) -> tuple[Hours, ...]:
    return tuple(Hours(_minutes(item["start"]), _minutes(item["end"])) for item in items)


def _week(item: Mapping[str, Any]) -> WeekPattern:
    valid_from = item.get("from")
    days: Mapping[str, Any] = item.get("days") or {}
    return WeekPattern(
        date.fromisoformat(valid_from) if valid_from else None, tuple(_hours(days.get(day, ())) for day in DAY_NAMES)
    )


def _region(item: Mapping[str, Any]) -> HolidayRegion:
    return HolidayRegion(
        item["country"], item.get("subdivision"), tuple(item.get("categories") or ()), bool(item.get("observed", True))
    )


def _exception(item: Mapping[str, Any]) -> CalendarException:
    return CalendarException(
        date.fromisoformat(item["start_date"]),
        date.fromisoformat(item["end_date"]),
        _hours(item.get("hours") or ()),
        item.get("name") or "",
        Decimal(str(item.get("day_value", 1))),
    )


def _dump(items: Sequence[BaseModel]) -> list[dict[str, Any]]:
    return [item.model_dump(mode="json", by_alias=True) for item in items]


# --- checks -------------------------------------------------------------------------------------------------------


def placement_issues(s: OSSession, calendar_id: uuid.UUID | None, parent_id: uuid.UUID) -> list[Issue]:
    """`calendar.cycle` or `calendar.too_deep` for hanging `calendar_id` (None: a new one) under `parent_id`.

    The chain may hold at most `MAX_CHAIN` calendars, counting those below the one that moves (spec §3.2). Reads every
    calendar of the tenant; the caller holds `lock_calendars`, so no other change of parents runs meanwhile.
    """
    parents: dict[uuid.UUID, uuid.UUID | None] = {
        id: parent for id, parent in s.execute(select(Calendar.id, Calendar.parent_id))
    }
    depth = 0
    current: uuid.UUID | None = parent_id
    while current is not None and depth <= len(parents):
        if current == calendar_id:
            return [Issue("calendar.cycle", ("parent_id",), {"parent_id": str(parent_id)})]
        depth += 1
        current = parents.get(current)
    height = 1 if calendar_id is None else _height(calendar_id, parents)
    if depth + height > MAX_CHAIN:
        return [Issue("calendar.too_deep", ("parent_id",), {"max": MAX_CHAIN})]
    return []


def _height(root: uuid.UUID, parents: Mapping[uuid.UUID, uuid.UUID | None]) -> int:
    """How many calendars the longest chain from `root` down holds, `root` included."""
    children: dict[uuid.UUID, list[uuid.UUID]] = {}
    for child, parent in parents.items():
        if parent is not None:
            children.setdefault(parent, []).append(child)
    height, level, seen = 0, [root], {root}
    while level:
        height += 1
        level = [child for node in level for child in children.get(node, ()) if child not in seen]
        seen.update(level)
    return height


def _zone_issues(parent_id: uuid.UUID | None, time_zone: str | None) -> list[Issue]:
    if parent_id is None and time_zone is None:
        return [Issue("value.invalid", ("time_zone",), {"reason": "required_without_parent"})]
    return []


def _hours_issues(hours: Sequence[HoursIn], path: tuple[str | int, ...]) -> list[Issue]:
    """Intervals of a day are sorted and don't overlap; touching is fine."""
    issues: list[Issue] = []
    latest = ""
    for index, item in enumerate(hours):
        if item.start < latest:
            issues.append(Issue("calendar.hours_overlap", (*path, index)))
        latest = max(latest, item.end)
    return issues


def _week_issues(weeks: Sequence[WeekPatternIn]) -> list[Issue]:
    issues: list[Issue] = []
    seen: set[date | None] = set()
    for index, pattern in enumerate(weeks):
        if pattern.valid_from in seen:
            when = pattern.valid_from.isoformat() if pattern.valid_from else None
            issues.append(Issue("calendar.duplicate_week", ("weeks", index, "from"), {"from": when}))
        seen.add(pattern.valid_from)
        for day in DAY_NAMES:
            issues.extend(_hours_issues(pattern.days.get(day, []), ("weeks", index, "days", day)))
    if weeks and None not in seen:
        issues.append(Issue("value.invalid", ("weeks",), {"reason": "missing_base_week"}))
    return issues


def _region_issues(regions: Sequence[HolidayRegionIn]) -> list[Issue]:
    issues: list[Issue] = []
    for index, region in enumerate(regions):
        part = unknown_part(HolidayRegion(region.country, region.subdivision, tuple(region.categories)))
        if part == "country":
            issues.append(_unknown(("holidays", index, "country"), "country", region.country))
        elif part == "subdivision":
            issues.append(_unknown(("holidays", index, "subdivision"), "subdivision", region.subdivision))
        elif part == "category":
            issues.extend(
                _unknown(("holidays", index, "categories", position), "category", category)
                for position, category in enumerate(region.categories)
                if unknown_part(HolidayRegion(region.country, region.subdivision, (category,))) == "category"
            )
    return issues


def _unknown(path: tuple[str | int, ...], part: str, value: str | None) -> Issue:
    return Issue("calendar.unknown_region", path, {"part": part, "value": value})


def _exception_issues(exceptions: Sequence[CalendarExceptionIn]) -> list[Issue]:
    issues: list[Issue] = []
    for index, item in enumerate(exceptions):
        issues.extend(_hours_issues(item.hours, ("exceptions", index, "hours")))
    latest: date | None = None
    for index in sorted(range(len(exceptions)), key=lambda i: exceptions[i].start_date):
        item = exceptions[index]
        if latest is not None and item.start_date <= latest:
            issues.append(Issue("calendar.exceptions_overlap", ("exceptions", index)))
        latest = item.end_date if latest is None else max(latest, item.end_date)
    return issues
