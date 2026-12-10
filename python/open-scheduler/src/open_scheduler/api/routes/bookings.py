"""Bookings (spec §5.4, §5.5; M2 spec §5, §8.5): every booking response carries `ETag: "<version>"` (except dry runs,
which save nothing); writes honour `If-Match`."""

import uuid
from typing import Annotated, Any

from fastapi import Query, Response

from ...schemas import (
    BookingIn,
    BookingOut,
    BookingPage,
    BookingPatch,
    BookingStatusName,
    BookingWrite,
    HandoverIn,
    HistoryPage,
    ReturnIn,
    StatusChangeIn,
)
from ..routing import (
    Approvable,
    Cursor,
    ExternalIdFilter,
    IfMatch,
    Include,
    Limit,
    Mine,
    OptionalTimeFrom,
    OptionalTimeTo,
    ResourceIdFilter,
    Session,
    WorkspaceFilter,
    expected_version,
    included,
    make_router,
    no_content,
    problems,
    set_etag,
)

__all__ = ["bookings"]

bookings = make_router("bookings")

DryRun = Annotated[
    bool,
    Query(
        description="Run every check and save nothing: the answer is 200 and adds `usage`, what the booking would "
        "use of each quota."
    ),
]
StatusFilter = Annotated[
    list[BookingStatusName] | None, Query(alias="status", description="Only bookings with one of these statuses.")
]
SeriesFilter = Annotated[uuid.UUID | None, Query(description="Only the occurrences of this series.")]
OverdueFilter = Annotated[
    bool,
    Query(
        description="Only the bookings checked out, not returned and past their end (M8 spec §5.1), across all dates."
    ),
]
_DRY_RUN: dict[int | str, dict[str, Any]] = {
    200: {"description": "A dry run: the booking as it would be saved, its warnings and usage.", "model": BookingWrite}
}


@bookings.get("/bookings", responses=problems())
def list_bookings(
    s: Session,
    workspace_id: WorkspaceFilter = None,
    start: OptionalTimeFrom = None,
    end: OptionalTimeTo = None,
    external_id: ExternalIdFilter = None,
    statuses: StatusFilter = None,
    series_id: SeriesFilter = None,
    mine: Mine = False,
    approvable: Approvable = False,
    overdue: OverdueFilter = False,
    resource_id: ResourceIdFilter = None,
    limit: Limit = 100,
    cursor: Cursor = None,
    include: Include = None,
) -> BookingPage:
    """A workspace's bookings that overlap `[from, to)` (at most 400 days), those with `external_id`, those with one
    of `status`, or the occurrences of the series `series_id`: at least one of the four, and all of those given apply.
    Every status by default. `include=allowed` adds `allowed`: for each booking of the page, what the host's hook
    allows the user with it, as the timeline says; `include=users` adds `users`: the names of the page's creators and
    people booked for, from the host's `get_user`.

    Across workspaces (M7 spec §3.5): `mine` keeps the caller's own bookings, `approvable` the requested ones they
    may approve (windowless, like `status`). Without `workspace_id`, one of the two is needed: the list searches
    every workspace the caller may view, or approve in; `mine` then needs `from`/`to` or `status`. Each booking is as
    the caller may see it. `overdue` keeps the loans out past their end, windowless (M8 spec §5.1); `include=users`
    also names who checked each out and took it back. `resource_id` keeps the resource's bookings, and without
    `workspace_id` searches every workspace the caller may view (a resource's page, M8 spec §10); it needs a window
    or another windowless filter."""
    return s.bookings.list(
        workspace_id,
        start=start,
        end=end,
        external_id=external_id,
        statuses=statuses,
        series_id=series_id,
        mine=mine,
        approvable=approvable,
        overdue=overdue,
        resource_id=resource_id,
        limit=limit,
        cursor=cursor,
        include=included(include, ("allowed", "users")),
    )


@bookings.post("/bookings", status_code=201, responses={**problems(409, 415), **_DRY_RUN})
def create_booking(s: Session, body: BookingIn, response: Response, dry_run: DryRun = False) -> BookingWrite:
    """The workspace comes from the booking type. 422 when the type's grid, its rules, a blocked period or a quota
    reject it (one item per broken rule), else 409 `booking.conflict` when the capacity check does; `warnings` lists
    what was let through: overflows and broken rules that only warn. The status is `requested` when the type needs
    approval, else `confirmed`; sending `status: confirmed` for a type that needs approval takes `booking.approve`."""
    created = s.bookings.create(body, dry_run=dry_run)
    if dry_run:
        response.status_code = 200
    else:
        set_etag(response, created.version)
    return created


@bookings.get("/bookings/{booking_id}", responses=problems())
def get_booking(s: Session, booking_id: uuid.UUID, response: Response) -> BookingOut:
    booking = s.bookings.get(booking_id)
    set_etag(response, booking.version)
    return booking


@bookings.patch("/bookings/{booking_id}", responses=problems(409, 412, 415))
def update_booking(
    s: Session,
    booking_id: uuid.UUID,
    body: BookingPatch,
    response: Response,
    if_match: IfMatch = None,
    dry_run: DryRun = False,
) -> BookingWrite:
    """Changes only the properties sent; `resources`, `fields` and `metadata` are replaced as a whole. Rules and
    quotas are checked again when the times, resources, amounts or type change, and only for what the change adds.
    Such a change to a confirmed booking of a type that needs approval makes it `requested` again. A declined or
    cancelled booking is 409 `booking.inactive`."""
    updated = s.bookings.update(booking_id, body, expected_version=expected_version(if_match), dry_run=dry_run)
    if not dry_run:
        set_etag(response, updated.version)
    return updated


@bookings.delete("/bookings/{booking_id}", status_code=204, response_class=Response, responses=problems(412))
def delete_booking(s: Session, booking_id: uuid.UUID, if_match: IfMatch = None) -> Response:
    s.bookings.delete(booking_id, expected_version=expected_version(if_match))
    return no_content()


# --- statuses (M2 spec §5.2, §5.3) ------------------------------------------------------------------------------------


@bookings.post("/bookings/{booking_id}/approve", responses=problems(409, 412, 415))
def approve_booking(
    s: Session,
    booking_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> BookingOut:
    """Approve the request's approval stage, with an optional comment; takes `booking.approve` at that stage. The
    last stage confirms it (`requested` → `confirmed`); an earlier one moves it on to the next, still `requested`,
    with a `booking.stage_approved` event (M8 spec §3.1). Any other status is 409 `booking.invalid_transition`; 409
    `booking.stale_stage` when another approve moved it on to a stage the user may not approve."""
    done = s.bookings.approve(booking_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done


@bookings.post("/bookings/{booking_id}/decline", responses=problems(409, 412, 415))
def decline_booking(
    s: Session,
    booking_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> BookingOut:
    """`requested` → `declined`, with an optional comment; takes `booking.approve`. The booking stops counting."""
    done = s.bookings.decline(booking_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done


@bookings.post("/bookings/{booking_id}/cancel", responses=problems(409, 412, 415))
def cancel_booking(
    s: Session,
    booking_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> BookingOut:
    """`requested` or `confirmed` → `cancelled`, with an optional comment; takes `booking.cancel`. The booking stops
    counting."""
    done = s.bookings.cancel(booking_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done


# --- handover (M8 spec §5.1) ------------------------------------------------------------------------------------------


@bookings.post("/bookings/{booking_id}/check-out", responses=problems(403, 404, 409, 412, 415, 422))
def check_out_booking(
    s: Session,
    booking_id: uuid.UUID,
    response: Response,
    body: HandoverIn | None = None,
    if_match: IfMatch = None,
) -> BookingOut:
    """Check a confirmed booking out, with an optional comment and time (`at`, default now, never ahead); takes
    `booking.handover`, or, for a type with `handover: "self"`, the booking being the user's own. 409
    `handover.off` for a type without handover; 409 `handover.state` (`params.state`) when it isn't confirmed, or is
    out or back already; 409 `handover.too_early` more than a day before its start. Emits `booking.checked_out`."""
    done = s.handover.check_out(
        booking_id,
        comment=body.comment if body else None,
        at=body.at if body else None,
        expected_version=expected_version(if_match),
    )
    set_etag(response, done.version)
    return done


@bookings.post("/bookings/{booking_id}/return", responses=problems(403, 404, 409, 412, 415, 422))
def return_booking(
    s: Session,
    booking_id: uuid.UUID,
    response: Response,
    body: ReturnIn | None = None,
    if_match: IfMatch = None,
) -> BookingOut:
    """Return a checked-out booking, with an optional comment and time; takes what a check-out takes. With
    `release` before its end, the booking ends at the return, rounded up to its type's grid (never shorter than one
    step), exempt from the type's rules and from approval, and gives back the quota it no longer uses. 409
    `handover.state` (`not_checked_out`, `returned`); 422 `value.invalid` at `at` (`future`, `before_check_out`).
    Emits `booking.returned`."""
    done = s.handover.return_(
        booking_id,
        comment=body.comment if body else None,
        at=body.at if body else None,
        release=body.release if body else False,
        expected_version=expected_version(if_match),
    )
    set_etag(response, done.version)
    return done


@bookings.get("/bookings/{booking_id}/history", responses=problems())
def booking_history(
    s: Session, booking_id: uuid.UUID, limit: Limit = 100, cursor: Cursor = None, include: Include = None
) -> HistoryPage:
    """Every status the booking has had, oldest first, each with the approval stage it was at and whom a substitute
    acted for (M8 spec §3.1, §3.3). A comment shows only to the booking's creator and to users who may approve it.
    `include=users` adds `users`: the names of the people who acted and of those a substitute acted for, from the
    host's `get_user`."""
    return s.bookings.history(booking_id, limit=limit, cursor=cursor, include=included(include, ("users",)))
