"""A workspace's tree, booking types and timeline (spec §5.2, §5.3)."""

import uuid

from fastapi import Response

from ...schemas import (
    BookingTypeIn,
    BookingTypeOut,
    BookingTypePatch,
    NodeIn,
    NodeOut,
    NodePatch,
    Page,
    TimelineOut,
)
from ..routing import Cursor, ExternalIdFilter, Limit, Session, TimeFrom, TimeTo, make_router, no_content, problems

__all__ = ["booking_types", "nodes", "timeline"]

nodes = make_router("tree")
booking_types = make_router("booking types")
timeline = make_router("timeline")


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
    return s.booking_types.create(body)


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


# --- timeline ---------------------------------------------------------------------------------------------------------


@timeline.get("/workspaces/{workspace_id}/timeline", responses=problems())
def get_timeline(
    s: Session,
    workspace_id: uuid.UUID,
    start: TimeFrom,
    end: TimeTo,
) -> TimelineOut:
    """Everything a timeline view of `[from, to)` needs. `busy` carries only the load other workspaces put on
    resources in this tree: no ids, types or details."""
    return s.timeline(workspace_id, start=start, end=end)
