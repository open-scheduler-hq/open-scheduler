"""A workspace's tree, booking types, blocked periods, timeline and utilization (spec §5.2, §5.3; M2 spec §4.4,
§10.1; M5 spec §13)."""

import uuid
from typing import Annotated

from fastapi import Query, Response

from ...engine.utilization import UtilizationStep
from ...schemas import (
    AllowedResourcesOut,
    BlockedPeriodIn,
    BlockedPeriodOut,
    BlockedPeriodPatch,
    BookingTypeCopyIn,
    BookingTypeIn,
    BookingTypeOut,
    BookingTypePatch,
    NodeIn,
    NodeOut,
    NodePatch,
    Page,
    TimelineOut,
    UtilizationOut,
)
from ..routing import (
    Cursor,
    ExternalIdFilter,
    Limit,
    Locale,
    OptionalTimeFrom,
    OptionalTimeTo,
    Session,
    TimeFrom,
    TimeTo,
    make_router,
    no_content,
    problems,
)

__all__ = ["blocked_periods", "booking_types", "nodes", "timeline", "utilization"]

nodes = make_router("tree")
booking_types = make_router("booking types")
blocked_periods = make_router("blocked periods")
timeline = make_router("timeline")
utilization = make_router("utilization")


# --- tree -------------------------------------------------------------------------------------------------------------


@nodes.get("/workspaces/{workspace_id}/nodes", responses=problems())
def list_nodes(s: Session, workspace_id: uuid.UUID) -> list[NodeOut]:
    """The whole tree as a flat list; `parent_id` and `position` give its shape."""
    return s.nodes.list(workspace_id)


@nodes.post("/workspaces/{workspace_id}/nodes", status_code=201, responses=problems(415))
def create_node(s: Session, workspace_id: uuid.UUID, body: NodeIn) -> NodeOut:
    """A resource node (`resource_id`) or a group (`label`)."""
    return s.nodes.create(workspace_id, body)


@nodes.patch("/nodes/{node_id}", responses=problems(415))
def update_node(s: Session, node_id: uuid.UUID, body: NodePatch) -> NodeOut:
    """Rename a group, or move a node to another parent (`null`: the root) or position."""
    return s.nodes.update(node_id, body)


@nodes.delete("/nodes/{node_id}", status_code=204, response_class=Response, responses=problems(409))
def delete_node(s: Session, node_id: uuid.UUID) -> Response:
    """Deletes the node and its subtree. 409 `node.in_use` while one of its resources has bookings here."""
    s.nodes.delete(node_id)
    return no_content()


# --- booking types ----------------------------------------------------------------------------------------------------


@booking_types.get("/booking-types", responses=problems())
def list_booking_types(
    s: Session,
    workspace_id: uuid.UUID,
    limit: Limit = 100,
    cursor: Cursor = None,
    external_id: ExternalIdFilter = None,
) -> Page[BookingTypeOut]:
    return s.booking_types.list(workspace_id, limit=limit, cursor=cursor, external_id=external_id)


@booking_types.post("/booking-types", status_code=201, responses=problems(409, 415))
def create_booking_type(s: Session, body: BookingTypeIn) -> BookingTypeOut:
    """`granularity` and `minute_step` set the grid that bookings start and end on, in the workspace's zone; `rules`
    (at most 20) are checked on every booking, rejecting it or adding a warning."""
    return s.booking_types.create(body)


@booking_types.get("/workspaces/{workspace_id}/allowed-resources", responses=problems())
def get_allowed_resources(
    s: Session,
    workspace_id: uuid.UUID,
    booking_type_id: uuid.UUID,
    user: Annotated[str | None, Query(min_length=1, max_length=255)] = None,
) -> AllowedResourcesOut:
    """The tree's resources that the type's `allowed_users` rules would refuse `user` (default: the caller), each with
    the rule's index, whether it rejects or warns, and whether `override_rules` can book it anyway: the same check
    bookings get (M8 spec §2.5). Needs `workspace.view`, and `workspace.book_others` for another user."""
    return s.principal_directory.allowed_resources(workspace_id, booking_type_id, user)


@booking_types.get("/booking-types/{booking_type_id}", responses=problems())
def get_booking_type(s: Session, booking_type_id: uuid.UUID) -> BookingTypeOut:
    return s.booking_types.get(booking_type_id)


@booking_types.patch("/booking-types/{booking_type_id}", responses=problems(409, 415))
def update_booking_type(s: Session, booking_type_id: uuid.UUID, body: BookingTypePatch) -> BookingTypeOut:
    return s.booking_types.update(booking_type_id, body)


@booking_types.delete(
    "/booking-types/{booking_type_id}", status_code=204, response_class=Response, responses=problems(409)
)
def delete_booking_type(s: Session, booking_type_id: uuid.UUID) -> Response:
    """409 `booking_type.in_use` while bookings use the type."""
    s.booking_types.delete(booking_type_id)
    return no_content()


@booking_types.post("/booking-types/{booking_type_id}/copy", status_code=201, responses=problems(409, 415))
def copy_booking_type(s: Session, booking_type_id: uuid.UUID, body: BookingTypeCopyIn) -> BookingTypeOut:
    """A new booking type with every property of this one but those given, and `prototype` false (M10 spec §3.6).
    A manager of a kind (`booking_type.manage:<kind>`) copies only the kind's prototype."""
    return s.booking_types.copy(booking_type_id, body)


# --- blocked periods --------------------------------------------------------------------------------------------------


@blocked_periods.get("/blocked-periods", responses=problems())
def list_blocked_periods(
    s: Session,
    workspace_id: uuid.UUID,
    start: OptionalTimeFrom = None,
    end: OptionalTimeTo = None,
    external_id: ExternalIdFilter = None,
    limit: Limit = 100,
    cursor: Cursor = None,
) -> Page[BlockedPeriodOut]:
    """A workspace's blocked periods; with `from` and `to` (both, at most 400 days apart), those that overlap
    `[from, to)`."""
    return s.blocked_periods.list(
        workspace_id, start=start, end=end, limit=limit, cursor=cursor, external_id=external_id
    )


@blocked_periods.post("/blocked-periods", status_code=201, responses=problems(409, 415))
def create_blocked_period(s: Session, body: BlockedPeriodIn) -> BlockedPeriodOut:
    """Rejects (or, with `on_violation: warn`, flags) the bookings that overlap `[start, end)`: of the types in
    `booking_type_ids` (empty: every type), on the resources under the nodes in `node_ids` (empty: the whole tree).
    Writing takes `workspace.admin`."""
    return s.blocked_periods.create(body)


@blocked_periods.get("/blocked-periods/{blocked_period_id}", responses=problems())
def get_blocked_period(s: Session, blocked_period_id: uuid.UUID) -> BlockedPeriodOut:
    return s.blocked_periods.get(blocked_period_id)


@blocked_periods.patch("/blocked-periods/{blocked_period_id}", responses=problems(409, 415))
def update_blocked_period(s: Session, blocked_period_id: uuid.UUID, body: BlockedPeriodPatch) -> BlockedPeriodOut:
    """Changes only the properties sent. Bookings already made stay as they are."""
    return s.blocked_periods.update(blocked_period_id, body)


@blocked_periods.delete(
    "/blocked-periods/{blocked_period_id}", status_code=204, response_class=Response, responses=problems()
)
def delete_blocked_period(s: Session, blocked_period_id: uuid.UUID) -> Response:
    s.blocked_periods.delete(blocked_period_id)
    return no_content()


# --- timeline ---------------------------------------------------------------------------------------------------------


@timeline.get("/workspaces/{workspace_id}/timeline", responses=problems())
def get_timeline(
    s: Session,
    workspace_id: uuid.UUID,
    start: TimeFrom,
    end: TimeTo,
    locale: Locale = "en",
    include_inactive: bool = False,
) -> TimelineOut:
    """Everything a timeline view of `[from, to)` needs. `busy` carries only the load other workspaces put on
    resources in this tree: no ids, types or details. `non_working` holds each calendar's non-working time, once per
    calendar a resource in the tree uses; `blocked_periods` those that overlap the window. A resource whose
    `active_until` is before the window's first day and that has no booking in it is left out, with its node, unless
    `include_inactive` (M10 spec §3.15); a person's last day the user may not see counts from today instead."""
    return s.timeline(workspace_id, start=start, end=end, locale=locale, include_inactive=include_inactive)


# --- utilization ------------------------------------------------------------------------------------------------------


@utilization.get("/workspaces/{workspace_id}/utilization", responses=problems())
def get_utilization(
    s: Session,
    workspace_id: uuid.UUID,
    start: TimeFrom,
    end: TimeTo,
    step: UtilizationStep = UtilizationStep.DAY,
    week_start: Annotated[int, Query(ge=1, le=7)] = 1,
) -> UtilizationOut:
    """What each resource of the workspace's tree uses of its capacity over `[from, to)` (at most 400 days), per
    day, week or month of the workspace's zone; weeks start on `week_start` (1 Monday to 7 Sunday). For each bucket:
    the hours a resource works and isn't wholly away (`present`), what's left of its capacity and what this
    workspace's shared bookings use, as shares of its capacity over those hours (`available`, `booked`), and `ratio`.
    Other workspaces' `everywhere` and `shared` bookings count as time away, so they don't tell an absence from an
    allocation. Bookings that block only their own workspace count for nothing. Only loads: no booking, type or
    reason."""
    return s.utilization(workspace_id, start=start, end=end, step=step, week_start=week_start)
