"""Series (M2 spec §7): a booking that repeats, expanded into ordinary bookings, its occurrences. Every series response
carries `ETag: "<version>"`; writes honour `If-Match`."""

import uuid

from fastapi import Response

from ...schemas import Page, SeriesIn, SeriesOut, SeriesPatch, SeriesWrite, StatusChangeIn
from ..routing import (
    Cursor,
    ExternalIdFilter,
    IfMatch,
    Limit,
    Session,
    expected_version,
    make_router,
    no_content,
    problems,
    set_etag,
)

__all__ = ["series"]

series = make_router("series")


@series.get("/series", responses=problems())
def list_series(
    s: Session, workspace_id: uuid.UUID, external_id: ExternalIdFilter = None, limit: Limit = 100, cursor: Cursor = None
) -> Page[SeriesOut]:
    """A workspace's series, oldest first; with `external_id`, only that one. Their occurrences are listed by
    `GET /bookings?series_id=`."""
    return s.series.list(workspace_id, external_id=external_id, limit=limit, cursor=cursor)


@series.post("/series", status_code=201, responses=problems(409, 415))
def create_series(s: Session, body: SeriesIn, response: Response) -> SeriesWrite:
    """A booking's fields plus `rule` (a subset of an RFC 5545 `RRULE`), `time_zone` (default: the workspace's) and
    `on_conflict`. Each occurrence is authorized and checked like a new booking, in date order, the earlier ones
    counting for the later. With `fail` (default), one rejected occurrence saves nothing: 409 `series.rejected`, whose
    `occurrences` lists each rejected one with its own problem. With `skip`, rejected ones go into `excluded` and are
    listed in `skipped` (409 too if none is left). `start`/`end` become the first occurrence's."""
    created = s.series.create(body)
    set_etag(response, created.version)
    return created


@series.get("/series/{series_id}", responses=problems())
def get_series(s: Session, series_id: uuid.UUID, response: Response) -> SeriesOut:
    found = s.series.get(series_id)
    set_etag(response, found.version)
    return found


@series.patch("/series/{series_id}", responses=problems(409, 412, 415))
def update_series(
    s: Session, series_id: uuid.UUID, body: SeriesPatch, response: Response, if_match: IfMatch = None
) -> SeriesWrite:
    """Only occurrences that haven't started change. A template change (`resources`, `fields`, `description`,
    `metadata`, `external_id`) updates each requested or confirmed one in place, as an update of that booking; each
    keeps its type. A schedule change (`rule`, `start`, `end` or `time_zone`, where they differ from the stored ones)
    ends the series before its next occurrence and starts a new series there: the answer, and its `ETag`, are the new
    series'. The dates excluded from there on stay excluded. A new `start` must be in the future, and so must the new
    series' first occurrence (`series.start_in_past`); a lone `end` is read against the template's start.
    `on_conflict` as on create."""
    updated = s.series.update(series_id, body, expected_version=expected_version(if_match))
    set_etag(response, updated.version)
    return updated


@series.delete("/series/{series_id}", status_code=204, response_class=Response, responses=problems(412))
def delete_series(s: Session, series_id: uuid.UUID, if_match: IfMatch = None) -> Response:
    """Deletes the occurrences that haven't started, whatever their status, and the series; the started ones stay
    as plain bookings."""
    s.series.delete(series_id, expected_version=expected_version(if_match))
    return no_content()


# --- statuses (M2 spec §7.4) ------------------------------------------------------------------------------------------


@series.post("/series/{series_id}/approve", responses=problems(412, 415))
def approve_series(
    s: Session,
    series_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> SeriesWrite:
    """Approves every requested occurrence that hasn't started, with an optional comment; takes `booking.approve` on
    each, and one refusal is 403 with nothing changed. `bookings` lists the ones that changed."""
    done = s.series.approve(series_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done


@series.post("/series/{series_id}/decline", responses=problems(412, 415))
def decline_series(
    s: Session,
    series_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> SeriesWrite:
    """Declines every requested occurrence that hasn't started (`booking.approve` on each)."""
    done = s.series.decline(series_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done


@series.post("/series/{series_id}/cancel", responses=problems(412, 415))
def cancel_series(
    s: Session,
    series_id: uuid.UUID,
    response: Response,
    body: StatusChangeIn | None = None,
    if_match: IfMatch = None,
) -> SeriesWrite:
    """Cancels every requested or confirmed occurrence that hasn't started (`booking.cancel` on each); they join
    `excluded`."""
    done = s.series.cancel(series_id, body.comment if body else None, expected_version=expected_version(if_match))
    set_etag(response, done.version)
    return done
