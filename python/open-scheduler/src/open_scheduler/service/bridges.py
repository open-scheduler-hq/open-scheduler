"""Bridge days for a person (M8 spec §4.6; plan decisions 24–26): `GET /v1/workspaces/{id}/bridge-days`.

A fact about the person's calendar, as `engine.bridges` finds it: no bookings are read. The element leaves out the
suggestions where the person already has something booked.
"""

import uuid
from datetime import date, timedelta
from typing import Final, cast

from sqlalchemy import select

from ..engine.bridges import bridge_days
from ..engine.calendars import localized, resolve
from ..engine.fields import Issue
from ..engine.localtime import local_date, zone
from ..errors import NotFound
from ..schemas import BridgeDaysOut, BridgeOffOut, BridgeOut
from ..storage.models import Resource, Workspace, WorkspaceNode
from .calendars import calendar_levels, resource_calendar_id
from .context import Context, get_or_404, raise_issues
from .convert import workspace_out

__all__ = ["MAX_BRIDGE_DAYS", "MAX_WINDOW_DAYS", "Bridges"]

MAX_BRIDGE_DAYS: Final = 3
MAX_WINDOW_DAYS: Final = 366
_DAY: Final = timedelta(days=1)
_FIRST_YEAR, _LAST_YEAR = 2, 9998  # bridge_days reads 14 days on each side of the window


def _years_on(day: date, years: int) -> date:
    """The same day `years` later (earlier when negative); 29 February goes to the 28th."""
    try:
        return day.replace(year=day.year + years)
    except ValueError:
        return day.replace(year=day.year + years, day=28)


class Bridges:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def suggest(
        self,
        workspace_id: uuid.UUID,
        *,
        resource_id: uuid.UUID,
        start: date | None = None,
        end: date | None = None,
        max_days: int = 2,
        locale: str = "en",
    ) -> BridgeDaysOut:
        """The resource's bridge days whose days to take lie in `start`..`end` (default: the workspace's current year;
        with one end given, a year from it), 1 to `max_days` (1–3) days each, holiday names in `locale` where the
        holiday library has them. `workspace.view`. 422 `bridge.window` for a window that ends before it starts or
        spans more than 366 days, `value.invalid` (`out_of_range`) for a date before year 2 or after year 9998; 404
        for a resource that isn't in the workspace's tree."""
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            if not 1 <= max_days <= MAX_BRIDGE_DAYS:
                raise_issues([Issue("value.invalid", ("max_days",), {"reason": "out_of_range"})])
            # The days looked at around the window, and a year from a date given alone, stay inside years 1 to 9999.
            outside = [(name, day) for name, day in (("from", start), ("to", end)) if day is not None]
            outside = [(name, day) for name, day in outside if not _FIRST_YEAR <= day.year <= _LAST_YEAR]
            raise_issues([Issue("value.invalid", (name,), {"reason": "out_of_range"}) for name, _ in outside])
            if start is None and end is None:
                year = local_date(self._ctx.now(), zone(workspace.time_zone)).year
                first, last = date(year, 1, 1), date(year, 12, 31)
            else:  # a year from the end that is given
                first = start if start is not None else _years_on(cast(date, end), -1) + _DAY
                last = end if end is not None else _years_on(first, 1) - _DAY
            if first > last or (last - first).days >= MAX_WINDOW_DAYS:
                raise_issues([Issue("bridge.window", ("to",), {"max_days": MAX_WINDOW_DAYS})])
            placed = s.scalar(
                select(WorkspaceNode.id)
                .where(WorkspaceNode.workspace_id == workspace_id, WorkspaceNode.resource_id == resource_id)
                .limit(1)
            )
            if placed is None:
                raise NotFound(f"resource {resource_id} isn't in workspace {workspace_id}'s tree")
            resource = get_or_404(s, Resource, resource_id)
            calendar_id = resource_calendar_id(resource)
            if calendar_id is None:
                return BridgeDaysOut(items=[])
            calendar = resolve(calendar_levels(s, calendar_id))
        found = bridge_days(calendar, first, last, max_days, holidays=localized(locale))
        return BridgeDaysOut(
            items=[
                BridgeOut(
                    take=list(bridge.take),
                    off=BridgeOffOut.model_validate(
                        {"from": bridge.off_from, "to": bridge.off_to, "days": bridge.off_days}
                    ),
                    holidays=list(bridge.holidays),
                )
                for bridge in found
            ]
        )
