"""Free time (M9 spec §5.1): `GET /v1/availability/free`."""

import uuid
from decimal import Decimal
from typing import Annotated

from fastapi import Query

from ...schemas import FreeTimeOut
from ..routing import Session, TimeFrom, TimeTo, make_router, problems

__all__ = ["availability"]

availability = make_router("availability")


@availability.get("/availability/free", responses=problems())
def get_free_time(
    s: Session,
    workspace_id: uuid.UUID,
    resource_id: Annotated[list[uuid.UUID], Query(description="The resources, 1–20, all in the workspace's tree.")],
    start: TimeFrom,
    end: TimeTo,
    length: Annotated[
        str, Query(max_length=64, description="The slot's length, an ISO 8601 duration (`PT2H`, `P1D`).")
    ],
    booking_type_id: uuid.UUID | None = None,
    amount: Annotated[
        Decimal | None, Query(description="What each resource must have left; default: the type's.")
    ] = None,
    step: Annotated[
        str | None, Query(max_length=64, description="Where slots start: whole minutes, `PT30M` by default.")
    ] = None,
) -> FreeTimeOut:
    """Slots of `[from, to)` (at most 62 days) in which every resource is free (M9 spec §5.1): inside its working time
    for timed bookings, outside the workspace's blocked periods, with `amount` left under its capacity counting the
    bookings of every workspace, and, with `booking_type_id`, where the type's grid, duration, notice, overlap and
    working-time rules find nothing. At most 50 slots, on the `step` grid in the workspace's zone. When the type's
    `allowed_users` rule refuses the caller a resource, it's listed in `refused` and no slot is offered. Concurrent
    rules, plugins' rules, quotas and approval aren't checked: a booking's dry run reports them. Says nothing about who
    holds a resource or why. Needs `workspace.view`."""
    return s.availability.free(
        workspace_id,
        resource_id,
        start=start,
        end=end,
        length=length,
        booking_type_id=booking_type_id,
        amount=amount,
        step=step,
    )
