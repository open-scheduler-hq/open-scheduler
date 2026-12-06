"""Reads across workspaces (M7 spec §3.4): which workspaces a list without `workspace_id` searches, and the caller's
own bookings or series ("mine": made by them, for them, or on their row, as notices count a booking's people, §2.3)."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import ColumnElement, or_, select

from ..engine.fields import Issue
from ..errors import ValidationFailed
from ..storage.models import (
    Booking,
    BookingResource,
    BookingSeries,
    BookingSeriesResource,
    BookingType,
    Resource,
    Workspace,
)
from ..storage.tenant import OSSession
from .context import Context
from .convert import workspace_out

__all__ = ["Searched", "mine", "require_scope", "searched"]


@dataclass(frozen=True)
class Searched:
    """The workspaces a list searches: `ids` None for every workspace of the tenant (no `IN` list), else these, which
    may be none (an empty page, read from nothing)."""

    ids: Sequence[uuid.UUID] | None

    def where(self, model: type[Booking] | type[BookingSeries] | type[BookingType]) -> ColumnElement[bool] | None:
        """The clause that keeps a list to these workspaces, or None for every workspace."""
        return None if self.ids is None else model.workspace_id.in_(list(self.ids))

    @property
    def empty(self) -> bool:
        return self.ids is not None and not self.ids


def require_scope(workspace_id: uuid.UUID | None, *, mine: bool, approvable: bool) -> None:
    """A list without a workspace needs `mine` or `approvable`: 422 `value.invalid` on `workspace_id`."""
    if workspace_id is None and not mine and not approvable:
        raise ValidationFailed([Issue("value.invalid", ("workspace_id",), {"reason": "missing"})])


def searched(ctx: Context, s: OSSession, action: str) -> Searched:
    """The workspaces where the hook allows `action` (`workspace.view` for `mine`, `workspace.approve` for
    `approvable`: someone who approves nothing searches nothing), each asked once."""
    workspaces = list(s.scalars(select(Workspace).order_by(Workspace.id)))
    allowed = [w.id for w in workspaces if ctx.allowed(action, workspace_out(w))]
    return Searched(None if len(allowed) == len(workspaces) else allowed)


def mine(s: OSSession, model: type[Booking] | type[BookingSeries], user_id: str) -> ColumnElement[bool]:
    """The rows whose people include the user: made by them, for them, or using the resource that is their row."""
    clauses: list[ColumnElement[bool]] = [model.created_by == user_id, model.booked_for == user_id]
    row = s.scalar(select(Resource.id).where(Resource.user_id == user_id))
    if row is not None:
        if model is Booking:
            on_row = select(BookingResource.booking_id).where(BookingResource.resource_id == row)
            clauses.append(Booking.id.in_(on_row))
        else:
            on_row = select(BookingSeriesResource.series_id).where(BookingSeriesResource.resource_id == row)
            clauses.append(BookingSeries.id.in_(on_row))
    return or_(*clauses)
