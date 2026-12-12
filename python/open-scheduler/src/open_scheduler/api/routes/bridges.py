"""Bridge days (M8 spec §4.6; plan decision 25): the working days worth taking off between holidays."""

import uuid
from datetime import date
from typing import Annotated

from fastapi import Query

from ...schemas import BridgeDaysOut
from ..routing import Locale, Session, make_router, problems

__all__ = ["bridges"]

bridges = make_router("bridges")


@bridges.get("/workspaces/{workspace_id}/bridge-days", responses=problems())
def bridge_days(
    s: Session,
    workspace_id: uuid.UUID,
    resource: Annotated[uuid.UUID, Query(description="The person (a resource in the workspace's tree).")],
    start: Annotated[
        date | None,
        Query(
            alias="from", description="The window's first day (default: 1 January of this year, or a year before `to`)."
        ),
    ] = None,
    end: Annotated[
        date | None,
        Query(
            alias="to", description="The window's last day (default: 31 December of this year, or a year after `from`)."
        ),
    ] = None,
    max_days: Annotated[int, Query(ge=1, le=3, description="The most days one suggestion takes.")] = 2,
    locale: Locale = "en",
) -> BridgeDaysOut:
    """Suggestions of 1 to `max_days` working days that join days off, at least one of them a holiday or a day off
    by exception, into a break at least twice as long, from the person's own calendar; the days to take lie in the
    window, at most 366 days long (422 `bridge.window`). Bookings aren't read: a client leaves out the days the person
    already has booked. Needs `workspace.view`; 404 for a resource that isn't in the workspace's tree."""
    return s.bridges.suggest(workspace_id, resource_id=resource, start=start, end=end, max_days=max_days, locale=locale)
