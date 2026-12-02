"""Bookings (spec §5.4, §5.5): every booking response carries `ETag: "<version>"`; writes honour `If-Match`."""

import uuid

from fastapi import Response

from ...schemas import BookingIn, BookingOut, BookingPatch, BookingWrite, Page
from ..routing import (
    Cursor,
    ExternalIdFilter,
    IfMatch,
    Limit,
    OptionalTimeFrom,
    OptionalTimeTo,
    Session,
    expected_version,
    make_router,
    no_content,
    problems,
    set_etag,
)

__all__ = ["bookings"]

bookings = make_router("bookings")


@bookings.get("/bookings", responses=problems())
def list_bookings(
    s: Session,
    workspace_id: uuid.UUID,
    start: OptionalTimeFrom = None,
    end: OptionalTimeTo = None,
    external_id: ExternalIdFilter = None,
    limit: Limit = 100,
    cursor: Cursor = None,
) -> Page[BookingOut]:
    """A workspace's bookings that overlap `[from, to)` (at most 400 days), or those with `external_id`."""
    return s.bookings.list(workspace_id, start=start, end=end, external_id=external_id, limit=limit, cursor=cursor)


@bookings.post("/bookings", status_code=201, responses=problems(409, 415))
def create_booking(s: Session, body: BookingIn, response: Response) -> BookingWrite:
    """The workspace comes from the booking type. 422 when the type's grid, its rules or a blocked period reject it
    (one item per broken rule), else 409 `booking.conflict` when the capacity check does; `warnings` lists what was
    let through: overflows and broken rules that only warn."""
    created = s.bookings.create(body)
    set_etag(response, created.version)
    return created


@bookings.get("/bookings/{booking_id}", responses=problems())
def get_booking(s: Session, booking_id: uuid.UUID, response: Response) -> BookingOut:
    booking = s.bookings.get(booking_id)
    set_etag(response, booking.version)
    return booking


@bookings.patch("/bookings/{booking_id}", responses=problems(409, 412, 415))
def update_booking(
    s: Session, booking_id: uuid.UUID, body: BookingPatch, response: Response, if_match: IfMatch = None
) -> BookingWrite:
    """Changes only the properties sent; `resources`, `fields` and `metadata` are replaced as a whole. Rules are
    checked again when the times, resources, amounts or type change, and only for what the change adds."""
    updated = s.bookings.update(booking_id, body, expected_version=expected_version(if_match))
    set_etag(response, updated.version)
    return updated


@bookings.delete("/bookings/{booking_id}", status_code=204, response_class=Response, responses=problems(412))
def delete_booking(s: Session, booking_id: uuid.UUID, if_match: IfMatch = None) -> Response:
    s.bookings.delete(booking_id, expected_version=expected_version(if_match))
    return no_content()
